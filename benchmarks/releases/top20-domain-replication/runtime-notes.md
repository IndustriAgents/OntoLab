# Review service observations

During the Luna music panel the blinded reviewer timed out on the card with hash `624f316768b37454430f3e5f830e19de00c2ec53cf59f71725e9d61aab8ef3c9`. This was a provider timeout at the configured 300 seconds. That card occupied position 11 in the direct queue and 12 in the direct-plus-verifier queue. OntoLab’s top 20 did not contain it.

The successful retry retains the same card, reviewer, prompt and queue position. For this first interrupted call, 300.032 seconds were reconstructed from the preceding verdict and the failure log timestamps. The primary metric charges that elapsed time on the same card wherever it appears. The time between attempts is excluded. On its own, this interruption is longer than the entire review budget. The unrestricted top-20 results and the separately labeled successful-attempt-only sensitivity distinguish extraction quality from that service interruption. The reviewer now checkpoints the elapsed time of a failed call before exiting.

The retry returned a supported verdict after about 5.75 seconds. The provider gave no usage for the failed attempt. Reviewer token totals include reported usage from successful calls, so any tokens consumed during the timeout are unknown.

The Luna sport panel also hit the 300-second timeout, on card `d0eac0b45ffc425e6695d670de7d3f80074125afba221081eed9e128c554a086`. Its checkpoint recorded 300.033 seconds before retry. The card occupied position 17 in direct and 20 in direct-plus-verifier, and was outside OntoLab’s top 20. Both interruptions therefore favored OntoLab on the timed metric. Neither changed which claims were selected.
