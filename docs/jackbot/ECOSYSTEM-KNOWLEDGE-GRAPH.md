# JACKBOT ecosystem knowledge graph

## Purpose and provenance

The graph is an evidence-backed index, not an inference engine that converts names into dependencies. Every node records entity type, stable ID, source reference, evidence reference, confidence and observation time. Every edge requires a recognized relation type, existing endpoints, source reference, evidence reference and confidence.

Confidence values:
- VERIFIED: independently checked evidence exists.
- STRONGLY_SUPPORTED: evidence supports the relationship, but a separate verifier has not promoted it.
- INFERRED: hypothesis only; never shown as verified.
- UNKNOWN: not enough evidence to conclude.

The graph store is append-only and restarts by replaying its journal. It rejects unknown relation names and secret-shaped properties. EVIDENCE_DESCRIBES_RESOURCE is a traceability edge used by ingestion; it does not assert a dependency.

## Supported entity types

Project, Repository, Branch, Commit, Pull Request, Workflow, Build, Deployment, Package, Module, Integration, Service, Agent, Capability, Evidence, Report, Risk, Requirement.

## Supported core relations

- PROJECT_CONTAINS_REPOSITORY
- REPOSITORY_CONTAINS_MODULE
- BRANCH_CONTAINS_COMMIT
- PR_MODIFIES_REPOSITORY
- WORKFLOW_VALIDATES_COMMIT
- DEPLOYMENT_BUILDS_FROM_COMMIT
- MODULE_DEPENDS_ON_MODULE
- SERVICE_CONNECTS_TO_SERVICE
- INTEGRATION_EXPOSES_CAPABILITY
- EVIDENCE_SUPPORTS_FINDING
- REPORT_REFERENCES_EVIDENCE

The additional EVIDENCE_DESCRIBES_RESOURCE edge ties an event evidence reference to the resource it describes.

## Query contract

createJackbotEcosystemGraph exposes open, upsertNode, addRelation, ingestEvent, addFinding, snapshot and a source/type-filtered query method. The caller must provide source/evidence provenance for every write. Dependencies are not inferred merely because two repositories or package manifests share a name; a future dependency adapter must submit explicit manifest evidence before a dependency edge is added.
