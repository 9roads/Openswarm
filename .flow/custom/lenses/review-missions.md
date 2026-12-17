# Mission integrity

## Scope

Inspect changes to mission dispatch, admission, claims, verification, credit, storage
and rendered evidence, including shared code and migrations.

## Method

Trace a request from authenticated repository and actor through every lookup and write.
Substitute an ID from another mission. Race two claimants, expire one lease and replay a
confirmation after a rollback. Trace attacker-controlled bytes, paths and links to their
parser, renderer and any filesystem, network or process operation.

## Threshold

Report a reachable cross-mission read or write, duplicate credit or event, multiple
winners or stale claimant, unbounded processing, or execution of submitted content.
Require evidence in the change and its callers. Skip speculative future features.

## Reporting

Cite the affected file and line, the smallest input or interleaving that demonstrates
the failure, its impact, and a concrete fix and regression test.
