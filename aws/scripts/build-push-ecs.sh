#!/usr/bin/env bash
set -euo pipefail

REGION="ap-south-1"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
ECR_REPO="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/andaaz-se-video-processor"

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
docker build -t andaaz-se-video-processor:latest aws/ecs/video_processor
docker tag andaaz-se-video-processor:latest "${ECR_REPO}:latest"
docker push "${ECR_REPO}:latest"

echo "Pushed ${ECR_REPO}:latest"
