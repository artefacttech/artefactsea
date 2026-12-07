# Patterns

New code that fits a pattern follows its shape. A new pattern gets a section here.

## Ports and adapters

The application declares each outside need as a port. Infrastructure provides the adapters. The entrypoint picks them. A fake per port lives next to the tests.

Used in: `modules/{{FEATURE}}/application/` (ports), `modules/{{FEATURE}}/infrastructure/` (item store), `shared/adapters/clock/` (clock).

## One use case per action

Every action a user, schedule or message starts is one use case, named verb first. It takes plain input and returns a plain result. Routes, consumers, scheduled starts and commands only translate.

Used in: the register item use case of `modules/{{FEATURE}}/application/`.

## Repository

One per aggregate, with its queries inside it. A method that must commit with another write takes a unit-of-work argument.

Used in: the item store port of `modules/{{FEATURE}}`.

## Not used yet

Outbox, idempotent consumer, state machine, versioned data and strangler. The code standard describes them. Add a section here when the first one lands.
