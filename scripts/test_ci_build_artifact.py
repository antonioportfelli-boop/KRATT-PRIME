import copy
from datetime import datetime, timezone
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("artifact_checker", Path(__file__).with_name("verify-ci-build-artifact.py"))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class ArtifactChecks(unittest.TestCase):
    def setUp(self):
        self.pins = dict(repository="owner/repo", repositoryId="42", commit="a"*40, tree="b"*40,
                         lockfileSha256="c"*64, workflowRef="owner/repo/.github/workflows/build.yml@refs/pull/2/merge",
                         workflowSha="d"*40, runId="8", runAttempt="1", jobKey="durability", artifactId=7)
        self.manifest = {k: self.pins[k] for k in checker.PINS}
        self.manifest.update(schema="kratt-ci-build-evidence/v1", classification="WORKFLOW_OBSERVATION",
                             authority="NONE", node="v22.24.0", buildCommand="npm run build",
                             regression=dict(command="npm test", tests=2, fail=0, skipped=0, todo=0, cancelled=0),
                             artifact=dict(file="kratt-dist.tar.gz", sha256=hashlib.sha256(b"dist").hexdigest()))
        self.manifest["regression"]["pass"] = 2
        self.metadata = dict(id=7, expired=False, created_at="2026-12-19T12:00:00Z", expires_at="2026-12-20T12:00:00Z",
                             name="kratt-build-evidence-" + "a"*40 + "-attempt-1",
                             workflow_run=dict(id=8, repository_id=42, head_repository_id=42, head_sha="a"*40))
        self.now = datetime(2026, 12, 19, 15, tzinfo=timezone.utc)

    def check(self, payload=b"dist", extra=None):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as z:
            z.writestr("manifest.json", json.dumps(self.manifest))
            z.writestr("kratt-dist.tar.gz", payload)
            if extra:
                z.writestr(extra, "")
        blob = stream.getvalue()
        self.metadata.setdefault("digest", "sha256:" + checker.digest(blob))
        return checker.verify(blob, self.metadata, self.pins, self.now)

    def test_match_has_no_authority(self):
        self.assertEqual(self.check()["authority"], "NONE")

    def test_provider_archive_digest_required(self):
        self.metadata["digest"] = "sha256:" + "0"*64
        with self.assertRaisesRegex(ValueError, "ARCHIVE_DIGEST_MISMATCH"):
            self.check()

    def test_payload_bytes_bound(self):
        with self.assertRaisesRegex(ValueError, "PAYLOAD_DIGEST_MISMATCH"):
            self.check(b"different fixture")

    def test_manifest_commit_tree_and_attempt_bound(self):
        original = copy.deepcopy(self.manifest)
        for field, value in [("commit", "f"*40), ("tree", "f"*40), ("runAttempt", "2")]:
            with self.subTest(field=field):
                self.manifest = dict(original, **{field: value})
                self.metadata.pop("digest", None)
                with self.assertRaisesRegex(ValueError, "MANIFEST_BINDING_MISMATCH"):
                    self.check()

    def test_unexpected_archive_entry_rejected(self):
        with self.assertRaisesRegex(ValueError, "UNEXPECTED_ZIP_ENTRIES"):
            self.check(extra="extra.txt")

    def test_provider_repository_bound(self):
        self.metadata["workflow_run"]["head_repository_id"] = 99
        with self.assertRaisesRegex(ValueError, "PROVIDER_BINDING_MISMATCH"):
            self.check()

    def test_expiry_and_invalid_time(self):
        self.metadata["expires_at"] = "2026-12-19T14:00:00Z"
        with self.assertRaisesRegex(ValueError, "ARTIFACT_OUTSIDE_VALIDITY"):
            self.check()
        self.metadata["expires_at"] = "not a timestamp"
        with self.assertRaisesRegex(ValueError, "INVALID_ARTIFACT_DATE"):
            self.check()

    def test_duplicate_json_disallowed(self):
        with self.assertRaisesRegex(ValueError, "DUPLICATE_JSON_KEY"):
            checker.parse(b'{"commit":"one","commit":"two"}')


if __name__ == "__main__":
    unittest.main()
