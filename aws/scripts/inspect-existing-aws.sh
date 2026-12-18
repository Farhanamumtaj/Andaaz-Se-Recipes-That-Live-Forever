#!/usr/bin/env bash
set -euo pipefail

REGION="ap-south-1"
BUCKET="andaaz-se-media-unique-id"
CLUSTER="ideal-horse-3uz0maAndaazSeCluster"
TASK_DEF="AndaazSeVideoProcessorTask:2"

echo "=== 1. Caller Identity ==="
aws sts get-caller-identity --region "$REGION"

echo -e "\n=== 2. DynamoDB Table Schemas ==="
for TABLE in AndaazSessions AndaazRecipes; do
  echo "--- $TABLE ---"
  aws dynamodb describe-table --table-name "$TABLE" --region "$REGION" \
    --query "Table.{KeySchema:KeySchema,GSIs:GlobalSecondaryIndexes[*].{IndexName:IndexName,KeySchema:KeySchema},Status:TableStatus}" \
    --output json || echo "MISSING OR INACCESSIBLE: $TABLE"
done

echo -e "\n=== 3. Existing Lambda Functions ==="
for FN in AndaazSeValidateUpload AndaazSeStartTranscription AndaazSeGetTranscription AndaazSeTranslateTranscript AndaazSeSessionApi AndaazSeAnalyzeAndReconcile AndaazSeMarkFailed; do
  echo "--- $FN ---"
  aws lambda get-function-configuration --function-name "$FN" --region "$REGION" \
    --query "{FunctionName:FunctionName,Runtime:Runtime,Handler:Handler,Timeout:Timeout,MemorySize:MemorySize,Role:Role}" \
    --output json 2>/dev/null || echo "NOT DEPLOYED: $FN"
done

echo -e "\n=== 4. ECS Cluster & Task Definition ==="
aws ecs describe-clusters --clusters "$CLUSTER" --region "$REGION" --output json || true
aws ecs describe-task-definition --task-definition "$TASK_DEF" --region "$REGION" \
  --query "taskDefinition.{Family:family,Revision:revision,Cpu:cpu,Memory:memory,TaskRole:taskRoleArn,ExecRole:executionRoleArn,Containers:containerDefinitions[*].{Name:name,Image:image}}" \
  --output json || true

echo -e "\n=== 5. S3 Public Access Block & CORS ==="
aws s3api get-public-access-block --bucket "$BUCKET" --region "$REGION" || true
aws s3api get-bucket-cors --bucket "$BUCKET" --region "$REGION" 2>/dev/null || echo "NO CORS CONFIGURED ON $BUCKET"

echo -e "\n=== 6. API Gateway HTTP APIs ==="
aws apigatewayv2 get-apis --region "$REGION" --query "Items[*].{ApiId:ApiId,Name:Name,Endpoint:ApiEndpoint,Protocol:ProtocolType}" --output json || true

echo -e "\n=== 7. Step Functions State Machines ==="
aws stepfunctions list-state-machines --region "$REGION" --output json || true

echo -e "\n=== 8. IAM Roles ==="
for ROLE in AndaazSeLambdaExecutionRole AndaazSeEcsTaskRole AndaazSeEcsExecutionRole AndaazSeTranscribeServiceRole AndaazSeStepFunctionsRole; do
  echo "--- $ROLE ---"
  aws iam list-attached-role-policies --role-name "$ROLE" --output json 2>/dev/null || echo "NOT FOUND: $ROLE"
  aws iam list-role-policies --role-name "$ROLE" --output json 2>/dev/null || true
done
