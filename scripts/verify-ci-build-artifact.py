#!/usr/bin/env python3
"""Offline byte and binding checks for a KRATT CI observation. Never grants authority."""
import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import sys
import zipfile
import zlib

LIMIT = 16 * 1024 * 1024
JSON_LIMIT = 32 * 1024
PINS = {
    "repository": r"[\w.-]+/[\w.-]+",
    "repositoryId": r"[1-9]\d{0,19}",
    "commit": r"[0-9a-f]{40}",
    "tree": r"[0-9a-f]{40}",
    "lockfileSha256": r"[0-9a-f]{64}",
    "workflowRef": r"[\x21-\x7e]{1,512}",
    "workflowSha": r"[0-9a-f]{40}",
    "runId": r"[1-9]\d{0,19}",
    "runAttempt": r"[1-9]\d{0,19}",
    "jobKey": r"[\w-]{1,128}",
}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def pairs_to_dict(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "DUPLICATE_JSON_KEY")
        result[key] = value
    return result


def parse(data):
    require(len(data) <= JSON_LIMIT, "JSON_TOO_LARGE")
    result = json.loads(data.decode("utf-8"), object_pairs_hook=pairs_to_dict)
    require(isinstance(result, dict), "EXPECTED_JSON_OBJECT")
    return result


def read_limited(path, limit):
    with Path(path).open("rb") as source:
        contents = source.read(limit + 1)
    require(len(contents) <= limit, "INPUT_TOO_LARGE")
    return contents


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify(archive, metadata, pins, now):
    require(len(archive) <= LIMIT, "ARCHIVE_TOO_LARGE")
    require(pins.keys() == PINS.keys() | {"artifactId"}, "EXPECTED_PIN_FIELDS")
    for key, pattern in PINS.items():
        require(type(pins[key]) is str and re.fullmatch(pattern, pins[key], re.ASCII), "INVALID_PIN")
    require(type(pins["artifactId"]) is int and pins["artifactId"] > 0, "INVALID_ARTIFACT_ID")
    require(type(metadata.get("id")) is int and metadata.get("id") == pins["artifactId"], "ARTIFACT_ID_MISMATCH")
    require(metadata.get("expired") is False, "ARTIFACT_EXPIRED")
    dates = []
    for key in ("created_at", "expires_at"):
        point = metadata.get(key)
        require(type(point) is str and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", point, re.ASCII), "INVALID_ARTIFACT_DATE")
        dates.append(datetime.fromisoformat(point[:-1] + "+00:00"))
    require(dates[0] <= now < dates[1], "ARTIFACT_OUTSIDE_VALIDITY")
    name = "kratt-build-evidence-" + pins["commit"] + "-attempt-" + pins["runAttempt"]
    require(metadata.get("name") == name, "ARTIFACT_NAME_MISMATCH")
    run = metadata.get("workflow_run")
    require(isinstance(run, dict), "MISSING_RUN")
    require(run.get("id") == int(pins["runId"]) and
            run.get("repository_id") == run.get("head_repository_id") == int(pins["repositoryId"]) and
            run.get("head_sha") == pins["commit"], "PROVIDER_BINDING_MISMATCH")
    outer = digest(archive)
    require(metadata.get("digest") == "sha256:" + outer, "ARCHIVE_DIGEST_MISMATCH")
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        entries = bundle.infolist()
        require(sorted(e.filename for e in entries) == ["kratt-dist.tar.gz", "manifest.json"],
                "UNEXPECTED_ZIP_ENTRIES")
        for entry in entries:
            bound = JSON_LIMIT if entry.filename == "manifest.json" else LIMIT
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                    and entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    and 0 < entry.file_size <= bound and not entry.flag_bits & 1, "INVALID_ZIP_ENTRY")
        manifest = parse(bundle.read("manifest.json"))
        payload = digest(bundle.read("kratt-dist.tar.gz"))
    require(manifest.keys() == PINS.keys() | {"schema", "classification", "authority",
            "node", "buildCommand", "regression", "artifact"}, "UNEXPECTED_MANIFEST_FIELDS")
    require(manifest["schema"] == "kratt-ci-build-evidence/v1" and
            manifest["classification"] == "WORKFLOW_OBSERVATION" and
            manifest["authority"] == "NONE", "UNEXPECTED_MANIFEST_SCOPE")
    require(all(manifest[k] == pins[k] for k in PINS), "MANIFEST_BINDING_MISMATCH")
    require(manifest["artifact"] == {"file": "kratt-dist.tar.gz", "sha256": payload}, "PAYLOAD_DIGEST_MISMATCH")
    counts = manifest["regression"]
    require(isinstance(counts, dict) and counts.keys() ==
            {"command", "tests", "pass", "fail", "skipped", "cancelled", "todo"} and
            counts["command"] == "npm test" and
            all(type(n) is int for k, n in counts.items() if k != "command") and
            counts["tests"] == counts["pass"] > 0 and
            all(counts[k] == 0 for k in ("fail", "skipped", "cancelled", "todo")), "INVALID_REGRESSION_SUMMARY")
    require(manifest["buildCommand"] == "npm run build" and type(manifest["node"]) is str and
            re.fullmatch(r"v22\.\d{1,4}\.\d{1,4}", manifest["node"], re.ASCII), "INVALID_BUILD_ENVIRONMENT")
    return dict(pins, archiveSha256=outer, payloadSha256=payload, tests=counts["tests"],
                verification="BYTE_BINDINGS_MATCH", authority="NONE")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive")
    cli.add_argument("provider_metadata")
    cli.add_argument("expected_pins")
    args = cli.parse_args()
    try:
        receipt = verify(read_limited(args.archive, LIMIT), parse(read_limited(args.provider_metadata, JSON_LIMIT)),
                         parse(read_limited(args.expected_pins, JSON_LIMIT)), datetime.now(timezone.utc))
    except (ValueError, OSError, RecursionError, OverflowError, RuntimeError, zipfile.BadZipFile, zlib.error) as err:
        code = str(err) if type(err) is ValueError and re.fullmatch(r"[A-Z_]+", str(err)) else "INVALID_EVIDENCE"
        print(json.dumps({"verification": "REJECTED", "reason": code, "authority": "NONE"}), file=sys.stderr)
        return 1
    print(json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
