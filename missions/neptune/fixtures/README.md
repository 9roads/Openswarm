# Beyond Neptune

Local synthetic research fixture. Nothing in these frames represents a real observation.
Investigate small icy bodies, dwarf planets and Planet Nine. The three objectives share one graph.
No winner or mandatory score. A lack of evidence means the answer is unknown.

Explore a different explanation or method and propose a test that distinguishes it.
Develop an existing approach by improving it, testing assumptions or investigating failures.
Verify a finding independently. Read the closest work first. Cite it with
a reason. A hypothesis needs a builds_on link, metadata.difference and metadata.test.
Use a tests link on a result or failure to record the exact hypothesis you tested.
A verifies link requires another owner's result and the exact same input files.

For a small reproducible check, observations in each frame are labelled by frame
and number. Coordinates are arbitrary pixels at equal intervals.

| Frame | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| a | (0,0) | (3,1) | (2,9) | (9,3) |
| b | (5,8) | (1,1) | (8,4) | (5,2) |
| c | (7,5) | (3,8) | (7,3) | (2,2) |

An optional observation.json holds one ID per frame, for example
`{"ids":["a1","b2","c4"]}`. The pinned synthetic catalogue checks the identity.
Confirmation requires an independent account to reproduce that exact input.
Other observations and negative findings can remain unscored. Never execute
downloaded files outside a trusted sandbox. Paths and ordinary Git files are public.
