"""Regression tests for scripts/deploy-release.sh rollback hardening and assessment-worker sync."""
from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path

from django.test import SimpleTestCase

REPO_ROOT = Path(__file__).resolve().parents[2]
DEPLOY_SCRIPT = REPO_ROOT / "scripts" / "deploy-release.sh"


class DeployReleaseScriptTests(SimpleTestCase):
    def test_script_syntax_and_workflow_yaml_are_valid(self):
        proc = subprocess.run(["bash", "-n", str(DEPLOY_SCRIPT)], capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        import yaml

        for rel in (".github/workflows/deploy.yml", "docker-compose.yml"):
            parsed = yaml.safe_load((REPO_ROOT / rel).read_text(encoding="utf-8"))
            self.assertIsInstance(parsed, dict)

    def test_prepare_skips_pruned_live_image_without_failing_and_records_present_image(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "repo"
            bin_dir = Path(tmp) / "bin"
            (work / "scripts").mkdir(parents=True)
            (work / "backend-django").mkdir(parents=True)
            bin_dir.mkdir(parents=True)

            script_copy = work / "scripts" / "deploy-release.sh"
            script_copy.write_text(DEPLOY_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8")
            script_copy.chmod(0o755)
            (work / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
            (work / "backend-django" / ".env").write_text("DJANGO_DEBUG=false\n", encoding="utf-8")

            subprocess.run(["git", "init", "-q"], cwd=work, check=True)
            subprocess.run(["git", "config", "user.email", "ci@bestway.test"], cwd=work, check=True)
            subprocess.run(["git", "config", "user.name", "CI"], cwd=work, check=True)
            subprocess.run(["git", "add", "scripts/deploy-release.sh", "docker-compose.yml"], cwd=work, check=True)
            subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=work, check=True)
            sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=work, text=True).strip()

            log_file = Path(tmp) / "docker.log"
            fake_docker = bin_dir / "docker"
            fake_docker.write_text(
                f"""#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "{log_file}"
if [[ "${{1:-}}" == "info" ]]; then
  echo "/"
  exit 0
fi
if [[ "${{1:-}}" == "compose" ]]; then
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -f) shift 2 ;;
      config) exit 0 ;;
      ps)
        if [[ "${{3:-}}" == "backend" ]]; then echo "cid-backend"; exit 0; fi
        if [[ "${{3:-}}" == "frontend" ]]; then echo "cid-frontend"; exit 0; fi
        exit 0
        ;;
      build) exit 0 ;;
      *) exit 0 ;;
    esac
  done
  exit 0
fi
if [[ "${{1:-}}" == "inspect" ]]; then
  if [[ "$*" == *"cid-backend"* ]]; then echo "sha256:prunedbackend000"; exit 0; fi
  if [[ "$*" == *"cid-frontend"* ]]; then echo "sha256:livefrontend111"; exit 0; fi
  exit 0
fi
if [[ "${{1:-}}" == "image" && "${{2:-}}" == "inspect" ]]; then
  if [[ "${{3:-}}" == "sha256:livefrontend111" ]]; then exit 0; fi
  exit 1
fi
if [[ "${{1:-}}" == "tag" ]]; then
  if [[ "${{2:-}}" == "sha256:prunedbackend000" ]]; then
    echo "Error response from daemon: No such image: sha256:prunedbackend000" >&2
    exit 1
  fi
  exit 0
fi
exit 0
""",
                encoding="utf-8",
            )
            fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IXUSR)

            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}"}
            proc = subprocess.run(
                ["bash", str(script_copy), "prepare", sha],
                cwd=work,
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
            self.assertIn("WARNING: backend live image sha256:prunedbackend000 is not present locally", proc.stderr)
            rollback_lines = (work / ".local" / "rollback-images").read_text(encoding="utf-8").splitlines()
            self.assertEqual(rollback_lines, ["frontend sha256:livefrontend111"])
            logged = log_file.read_text(encoding="utf-8")
            self.assertNotIn("tag sha256:prunedbackend000", logged)
            self.assertIn("tag sha256:livefrontend111 bestway-rollback/frontend:previous", logged)

    def test_activate_force_recreates_assessment_worker_and_checks_running_state(self):
        script_text = DEPLOY_SCRIPT.read_text(encoding="utf-8")
        self.assertIn("app_services=(backend frontend assessment-worker game-scheduler telegram-bot)", script_text)
        self.assertIn('up -d --no-build --wait --wait-timeout 300 --force-recreate "${app_services[@]}"', script_text)
        self.assertIn("assessment-worker is not running after activation", script_text)
        self.assertIn('docker image inspect "$image_id" >/dev/null 2>&1', script_text)
        self.assertIn('No local rollback image recorded for $svc; skipping rollback for $svc.', script_text)
