"""Independent consumer of the public ASCII/integer v1 fixture. No admission."""
import hashlib
import json
import math
import pathlib
import sys


def digest(data):
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False, allow_nan=False,
                         separators=(',', ':')).encode('utf-8')
    return 'sha256:' + hashlib.sha256(payload).hexdigest()


def validate(data, report):
    d = data['input'].copy()
    if d.get('schemaVersion') != 'relativity/v1':
        raise ValueError('ENVELOPE')
    wanted = d.pop('inputDigest')
    identifier = d.pop('decisionId')
    if digest(d) != wanted or identifier != 'rg-' + wanted[7:]:
        raise ValueError('DIGEST')
    weights = d['preferenceWeights']
    if weights is not None and (len(weights) != 3 or not any(weights) or
                                any(type(v) != int or v < 0 or v > 10000 for v in weights)):
        raise ValueError('WEIGHTS')
    rows = report['scenarios']
    if report['decisionId'] != identifier or report['admission'] != 'NONE':
        raise ValueError('REPORT')
    if not rows or report['scenarioCoverage']['evaluated'] != len(rows):
        raise ValueError('COVERAGE')
    for item in rows:
        row = item.copy()
        ref = row.pop('receipt')
        if digest({'decision': wanted, 'version': data['q']['version'], 'result': row}) != ref:
            raise ValueError('RECEIPT')
        if row['distance'] != int(row['choice'] != report['baselineDecision']):
            raise ValueError('DISTANCE')
        if not (0 <= row['weight'] <= 1e6):
            raise ValueError('INVALID_METRIC')
    total = math.fsum(r['weight'] for r in rows)
    if not total:
        raise ValueError('DENOMINATOR')
    stability = 1 - math.fsum(r['distance'] * r['weight'] for r in rows) / total
    if not math.isclose(stability, report['stability'], abs_tol=1e-12, rel_tol=0):
        raise ValueError('STABILITY')
    return {'decisionId': identifier, 'receipts': len(rows), 'stability': stability, 'admission': 'NONE'}


def main(folder):
    fixture = json.loads((folder / 'DECISION_SCENARIOS.json').read_text())
    report = json.loads((folder / 'ANALYSIS_REPORT.json').read_text())
    observed = validate(fixture, report)
    if observed['receipts'] != 20 or observed['stability'] != 0.5:
        raise ValueError('GOLDEN')
    for key, value, code in [('schemaVersion', 'v2', 'ENVELOPE'), ('tenantId', 'other', 'DIGEST')]:
        altered = dict(fixture, input={**fixture['input'], key: value})
        try:
            validate(altered, report)
        except ValueError as error:
            if str(error) != code:
                raise
        else:
            raise ValueError('NEGATIVE_ACCEPTED')
    print(json.dumps(observed, sort_keys=True))


if __name__ == '__main__':
    main(pathlib.Path(sys.argv[1]))
