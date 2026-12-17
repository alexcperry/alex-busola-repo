# Busola 0.1.7 quality pass — 2026-11-29

Preserves the November 26 own-key release and traveler state. Headroom and OmniRoute remain the central processing and model-selection chain; their services and configuration are unchanged.

Changes: resolve bounded Headroom retrieval calls; retain an AI-selected complete itinerary on compatible budget-only edits; refresh missing source slots without repeating verified work; preserve partial source results; reject expired promotional price windows; improve hotel occupancy/unit discovery; batch bounded source verification; include supplier URLs in recommendation facts; shorten replies and accept literal city/night wording.

Validation: 817 offline tests passed. Actual staging One Brain profile readback/recall and browser microphone → Deepgram → AI → ElevenLabs v4 Turbo → Simli session passed. Automated voice evidence does not establish subjective listening quality.

An unfamiliar Manchester–Vienna–Prague trip produced all eight priced components, correct three/four-night stays, and supplier links in 75.0 seconds (58.7 seconds sourcing). Its EUR 3000→2750 revision took 13.3 seconds, performed no search and retained every selection including the food tour. Prices are published estimates, not confirmed date/party availability. An injected post-sourcing failure on Portugal–Spain resumed with ten sourced components and no new search, then retained the Alfama tour after EUR 5500→5250.

Earlier runs reproduced upstream NVIDIA cancellations and OmniRoute 504s at 65 seconds. A successful final run is not proof that all provider outages are eliminated. No router patch is included in this app release. Raw evidence and public activation/readback results reside outside source in the integrated-quality artifact directory; public deployment must be verified separately.
