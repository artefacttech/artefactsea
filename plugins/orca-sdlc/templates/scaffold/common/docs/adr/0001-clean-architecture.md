# 0001. Four rings and ports in every package

Status: Accepted

## Context

{{PROD}} will change databases, providers and frameworks over its life. Code that mixes business rules with drivers and frameworks makes each change touch everything. Tests that need a database run slowly and break often.

## Decision

- Every package has four rings: domain, application, infrastructure and interface, entrypoints.
- Dependencies point inward. Domain imports only domain. Application imports its domain and its own ports.
- Application declares each outside need as a port. Adapters implement the ports. Entrypoints pick the adapters.
- A module imports another module only through its public entry.
- The boundary linter of each package enforces these rules in `make lint`.

## Consequences

- A change of database, provider or framework touches adapters and entrypoints only.
- Unit tests run on fakes of the ports, without a database.
- Each outside system needs a port and an adapter. That is more files for a small feature.
- A module with no rules of its own may skip `domain/`.
