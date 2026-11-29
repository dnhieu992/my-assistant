#!/usr/bin/env bash
# Chạy trên VPS: cập nhật code và khởi động lại bot.
#   ssh -i ~/.ssh/vietnix-vps root@14.225.220.202 'bash /root/my-assistant/deploy/deploy.sh'
set -euo pipefail
export PATH=/root/.nvm/versions/node/v25.9.0/bin:$PATH
cd /root/my-assistant
git pull --ff-only
npm ci --no-audit --no-fund
npm run build
npm prune --omit=dev --no-audit --no-fund
systemctl restart assistant
sleep 3
systemctl --no-pager --lines=15 status assistant
