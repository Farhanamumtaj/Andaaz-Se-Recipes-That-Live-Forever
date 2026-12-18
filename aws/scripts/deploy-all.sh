#!/usr/bin/env bash
set -euo pipefail

# Andaaz Se CloudShell Code & State Machine Update Script (ap-south-1)
# Safe update mode:
# - Never creates new AWS resources (fails clearly if required resources do not exist).
# - Never modifies CORS, Cognito, IAM roles/policies, API Gateway, or Lambda environment variables.
# - Packages aws/shared (including batching.py) and aws/lambdas into every resolved existing Lambda.
# - Sets AndaazSeAnalyzeAndReconcile timeout to 600 seconds.
# - Updates the existing Step Functions definition (preserving existing ECS cluster/task/network & role).

REGION="${AWS_REGION:-ap-south-1}"
ECS_CLUSTER="ideal-horse-3uz0maAndaazSeCluster"
ECS_TASK_DEF="AndaazSeVideoProcessorTask:2"
SFN_NAME="AndaazSeRecipePipeline"
API_NAME="AndaazSeHttpApi"
UPDATE_EXISTING_LAMBDAS=true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --update-existing-lambdas) UPDATE_EXISTING_LAMBDAS=true; shift ;;
    --cors-origin|--frontend-origin)
      echo "Notice: Ignoring $1; CORS modification is disabled to avoid overwriting existing CORS settings."
      shift 2
      ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
CLUSTER_ARN="arn:aws:ecs:${REGION}:${ACCOUNT_ID}:cluster/${ECS_CLUSTER}"
TASK_DEF_ARN="$(aws ecs describe-task-definition --task-definition "$ECS_TASK_DEF" --region "$REGION" --query 'taskDefinition.taskDefinitionArn' --output text)"

echo "Updating Andaaz Se AWS Backend code in ${REGION} (Account: ${ACCOUNT_ID})"
echo "Safe mode active: preserving all existing CORS, Cognito, IAM, API Gateway, and Lambda environment variables."

resolve_existing_lambda() {
  for candidate in "$@"; do
    if aws lambda get-function --function-name "$candidate" --region "$REGION" >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

echo "1) Packaging Python Lambda bundle (including aws/shared and aws/lambdas)..."
BUILD_DIR="/tmp/andaaz_lambda_pkg"
rm -rf "$BUILD_DIR" /tmp/andaaz_lambda.zip
mkdir -p "$BUILD_DIR"
cp -R aws/shared "$BUILD_DIR/shared"
cp -R aws/lambdas "$BUILD_DIR/lambdas"
(cd "$BUILD_DIR" && zip -qr /tmp/andaaz_lambda.zip .)

update_existing_lambda() {
  local fn_name="$1"
  local handler="$2"
  local timeout="$3"
  local memory="$4"

  aws lambda update-function-code \
    --function-name "$fn_name" \
    --zip-file fileb:///tmp/andaaz_lambda.zip \
    --region "$REGION" >/dev/null
  aws lambda wait function-updated --function-name "$fn_name" --region "$REGION"

  # Update runtime/handler/timeout/memory ONLY — omit --environment so existing env vars are preserved.
  aws lambda update-function-configuration \
    --function-name "$fn_name" \
    --handler "$handler" \
    --runtime python3.11 \
    --timeout "$timeout" \
    --memory-size "$memory" \
    --region "$REGION" >/dev/null
  aws lambda wait function-active-v2 --function-name "$fn_name" --region "$REGION" 2>/dev/null || sleep 2
  echo "   Updated Lambda code & config (env preserved): $fn_name ($handler, timeout=${timeout}s)"
}

echo "2) Resolving existing Lambda functions..."
ANALYZE_FN="$(resolve_existing_lambda "AndaazSeAnalyzeAndReconcile")" || {
  echo "ERROR: Required Lambda AndaazSeAnalyzeAndReconcile not found in ${REGION}."
  exit 1
}
SESSION_API_FN="$(resolve_existing_lambda "AndaazSeSessionApi")" || {
  echo "ERROR: Required Lambda AndaazSeSessionApi not found in ${REGION}."
  exit 1
}
VALIDATE_FN="$(resolve_existing_lambda "AndaazSeValidateUpload")" || {
  echo "ERROR: Required Lambda AndaazSeValidateUpload not found in ${REGION}."
  exit 1
}
START_TRANSCRIPTION_FN="$(resolve_existing_lambda "AndaazSePipelineStartTranscription" "AndaazSeStartTranscription")" || {
  echo "ERROR: Neither AndaazSePipelineStartTranscription nor AndaazSeStartTranscription was found in ${REGION}."
  exit 1
}
GET_TRANSCRIPTION_FN="$(resolve_existing_lambda "AndaazSePipelineGetTranscription" "AndaazSeGetTranscription")" || {
  echo "ERROR: Neither AndaazSePipelineGetTranscription nor AndaazSeGetTranscription was found in ${REGION}."
  exit 1
}
TRANSLATE_FN="$(resolve_existing_lambda "AndaazSeTranslateTranscript" || true)"
MARK_FAILED_FN="$(resolve_existing_lambda "AndaazSeMarkFailed" || true)"

echo "   Resolved StartTranscription: ${START_TRANSCRIPTION_FN}"
echo "   Resolved GetTranscription:   ${GET_TRANSCRIPTION_FN}"

echo "3) Updating existing Lambda function code..."
update_existing_lambda "$ANALYZE_FN" "lambdas.pipeline_tasks.analyze_frames_and_reconcile.lambda_handler" 600 1024
update_existing_lambda "$SESSION_API_FN" "lambdas.session_api.handler.lambda_handler" 60 512

if [[ "$UPDATE_EXISTING_LAMBDAS" == "true" ]]; then
  update_existing_lambda "$VALIDATE_FN" "lambdas.pipeline_tasks.validate_upload_task.lambda_handler" 60 512
  update_existing_lambda "$START_TRANSCRIPTION_FN" "lambdas.pipeline_tasks.start_transcription_task.lambda_handler" 60 512
  update_existing_lambda "$GET_TRANSCRIPTION_FN" "lambdas.pipeline_tasks.get_transcription_task.lambda_handler" 60 512
  if [[ -n "$TRANSLATE_FN" ]]; then
    update_existing_lambda "$TRANSLATE_FN" "lambdas.pipeline_tasks.translate_recipe_task.lambda_handler" 60 512
  fi
  if [[ -n "$MARK_FAILED_FN" ]]; then
    update_existing_lambda "$MARK_FAILED_FN" "lambdas.pipeline_tasks.mark_failed_task.lambda_handler" 30 256
  fi
fi

echo "4) Updating existing Step Functions State Machine definition..."
EXISTING_SFN_ARN="$(aws stepfunctions list-state-machines --region "$REGION" --query "stateMachines[?name=='${SFN_NAME}'].stateMachineArn | [0]" --output text)"
if [[ -z "$EXISTING_SFN_ARN" || "$EXISTING_SFN_ARN" == "None" ]]; then
  echo "ERROR: Existing Step Functions state machine '${SFN_NAME}' not found. Resource creation is disabled."
  exit 1
fi

EXISTING_SFN_DEF="/tmp/andaaz_existing_sfn_def.json"
aws stepfunctions describe-state-machine \
  --state-machine-arn "$EXISTING_SFN_ARN" \
  --region "$REGION" \
  --query "definition" \
  --output text > "$EXISTING_SFN_DEF"

ASL_RENDERED="/tmp/andaaz_pipeline_rendered.json"
python3 - <<PY
import json
from pathlib import Path

text = Path("aws/stepfunctions/andaaz_pipeline.asl.json").read_text()

cluster_arn = "${CLUSTER_ARN}"
task_def_arn = "${TASK_DEF_ARN}"
subnets_json = "[]"
sgs_json = "[]"

try:
    existing_def = json.loads(Path("${EXISTING_SFN_DEF}").read_text())
    ecs_params = existing_def.get("States", {}).get("ExtractAudioAndFrames", {}).get("Parameters", {})
    cluster_arn = ecs_params.get("Cluster") or cluster_arn
    task_def_arn = ecs_params.get("TaskDefinition") or task_def_arn
    awsvpc = ecs_params.get("NetworkConfiguration", {}).get("AwsvpcConfiguration", {})
    if awsvpc.get("Subnets"):
        subnets_json = json.dumps(awsvpc["Subnets"])
    if awsvpc.get("SecurityGroups"):
        sgs_json = json.dumps(awsvpc["SecurityGroups"])
except Exception:
    pass

mark_failed_name = "${MARK_FAILED_FN}" or "AndaazSeMarkFailed"
replacements = {
    "\${ValidateUploadLambdaArn}": "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:${VALIDATE_FN}",
    "\${EcsClusterArn}": cluster_arn,
    "\${EcsTaskDefinitionArn}": task_def_arn,
    "\${EcsSubnetsJson}": subnets_json,
    "\${EcsSecurityGroupsJson}": sgs_json,
    "\${StartTranscriptionLambdaArn}": "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:${START_TRANSCRIPTION_FN}",
    "\${GetTranscriptionLambdaArn}": "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:${GET_TRANSCRIPTION_FN}",
    "\${AnalyzeReconcileLambdaArn}": "arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:${ANALYZE_FN}",
    "\${MarkFailedLambdaArn}": f"arn:aws:lambda:${REGION}:${ACCOUNT_ID}:function:{mark_failed_name}",
}
for k, v in replacements.items():
    text = text.replace(k, v)
Path("${ASL_RENDERED}").write_text(text)
PY

aws stepfunctions update-state-machine \
  --state-machine-arn "$EXISTING_SFN_ARN" \
  --definition file://"${ASL_RENDERED}" \
  --region "$REGION" >/dev/null
echo "   Updated Step Functions definition: ${EXISTING_SFN_ARN}"

API_ENDPOINT="$(aws apigatewayv2 get-apis --region "$REGION" --query "Items[?Name=='${API_NAME}'].ApiEndpoint | [0]" --output text 2>/dev/null || true)"
echo -e "\n=== SAFE UPDATE COMPLETE ==="
if [[ -n "$API_ENDPOINT" && "$API_ENDPOINT" != "None" ]]; then
  echo "Existing API Gateway Endpoint (unchanged): ${API_ENDPOINT}"
fi
