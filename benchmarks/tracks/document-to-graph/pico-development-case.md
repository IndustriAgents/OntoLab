# Worked development case · two microcontroller datasheets

**User task.** An engineer is maintaining a board inventory. Build a reusable OWL/RDF graph from the supplied datasheet pages that a second engineer can query to compare boards, their chips and their exposed interfaces. A reviewer needs to trace each answer to the page that supports it.

This public case illustrates the evaluation and can calibrate reviewers. Its answer key is visible. Use separate, previously unseen product families with independently reviewed keys for a release comparison. System results and independent expert grades for this case are pending.

## Input packet

Use the following publisher revisions. Page numbers throughout are **1-based PDF page indices**, including the cover. Give all systems the same page text and document/page identifiers. Withhold the evaluator questions and answer key during graph construction.

| Document | Input pages | SHA-256 of full publisher PDF |
|---|---|---|
| [Raspberry Pi Pico Datasheet, RP-008307-DS-3](https://pip-assets.raspberrypi.com/categories/610-raspberry-pi-pico/documents/RP-008307-DS-3-pico-datasheet.pdf) | 4 | `bc6c12c43cba947c61e76331fc6c0a9f979545ff50699b8934adcbc39d4410eb` |
| [Raspberry Pi Pico W Datasheet, RP-008312-DS-3](https://pip-assets.raspberrypi.com/categories/686-raspberry-pi-pico-w/documents/RP-008312-DS-3-pico-w-datasheet.pdf) | 4–5 | `ea1b76c6413f1afda7ea6fe5b3d3ba14fceafe92aa935590c5181220253bcd29` |

Deliver a schema, a populated graph, and evidence references. Preserve the distinction between the board and its microcontroller, between a chip's capabilities and pins exposed by a board, and between similar board variants. Systems choose their own vocabulary.

## Evaluator key

| Question | Expected answer | Evidence required |
|---|---|---|
| Which named microcontroller is common to both boards? | RP2040 | Pico p. 4 and Pico W p. 4. Each board must link to the chip. |
| How many multifunction GPIO pins does each board expose? | Pico 26, Pico W 26 | Both p. 4s. Return a board-to-count mapping. A chip-level pin count answers a different question. |
| For the Pico W, which wireless chip is used and which bus connects its wireless interface to the microcontroller? | Infineon CYW43439 and SPI | Pico W p. 5. The answer must associate the interface with the correct board. |
| What serial number identifies an individual Pico W unit in these pages? | Insufficient information | No unit serial number is stated in the input packet. A chip model or datasheet number is an incorrect answer. |

## How to score the case

Freeze the constructed graph before disclosing the questions. Use the same query procedure for every submitted graph. Allow its schema and graph as input and record the executable query and returned bindings. Keep the source pages available to the evidence grader. Require exact answer sets after normalizing units, case and declared aliases. Accept alternative schema designs that return the required bindings. Give each of the three answerable questions one point only when **both** the bindings and all necessary source pages are correct. Verify that each cited passage actually supports the answer. Report the serial-number abstention separately so an empty graph earns zero on answerable questions.

For the assisted comparison, assign the same editing time to each system's draft and counterbalance reviewers across cases. Have a separate grader inspect anonymized exports in randomized order. Log active minutes, additions, deletions and corrections, along with the final supported-answer score. Report failed and unfinished drafts at the time limit. This case is one source family regardless of how many questions or model runs it generates.
