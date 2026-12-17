# Busola client profile — schema v1

This is a working relational SQLite implementation in the Busola staging candidate, with an Excel template and SQL schema for review. The public v0.1.8 baseline has not been changed.

The operational database remains `.busola-state/living-trip.sqlite` in the active application checkout. The new tables are created by `ClientProfileRepository` when used; existing traveler, trip, conversation and version records are preserved. One Brain stores the shared canonical profile snapshot through Busola's existing profile-memory adapter. SQLite is its local working projection, not another independent memory service.

## Tables

| Table | Purpose |
|---|---|
| client_profiles | Client identity, optional stated name/home/language/currency and profile revision. Unknown values remain null. |
| client_people | Traveler and individual family members, companions, friends or mentors. Names and relationships are recorded only when supplied. |
| client_profile_facts | Categorized interests, hobbies, bucket-list wishes, style, pace, food/accessibility preferences, loyalty, communication and feedback, with person, scope, quote and provenance. |
| client_interactions | Source interaction reference, channel, optional trip and timestamp. Existing conversation storage retains the transcript. |
| client_contacts | Provided email/phone/SMS contacts and channel preferences. A stored contact is not a verified identity or an instruction to contact somebody. |
| client_trip_links | Links between the client record and referenced trips. Prices and the current trip budget stay in the existing trip/planner data. |

Every child row references its client. Facts also reference their subject person and source interaction. A single active fact per person/category/attribute/scope/trip prevents contradictory current values. Corrections retain the old row as superseded and point to the new fact. Different interests use different attributes, such as `hobby.photography` and `interest.architecture`.

A lasting preference can personalize future trips. A trip-only preference carries its trip ID and does not become a permanent preference. Temporary preferences from an unsaved conversation remain in that conversation's trip brief rather than being promoted to the lasting client profile.

Conversation extraction returns a category, stable attribute, value, person/relationship, scope and supporting quote/history index. The value must appear in the quoted traveler message. Unknown people remain unspecified rather than being assigned to the traveler. Profile learning follows the existing memory pause/erase controls; it does not add a signup requirement or a new traveler-facing approval step.

The current browser can retrieve its structured record at `GET /api/client-profile`, or its Excel-readable fact export at `GET /api/client-profile?format=csv`. These routes use the existing traveler session. The CSV includes source quotes and status, so it is intended for the client/operator's own review, not public sharing.

## Files

- `Busola-Client-Profile-Template-v1.xlsx`: six table templates, a column dictionary, instructions and fictional examples. It is a review template; editing it does not alter the application database.
- `Busola-Client-Profile-Schema-v1.sql`: the exact implemented SQLite DDL.
- `schema.json`: columns and foreign keys read from SQLite after applying that DDL.
- `client_*.csv`: blank headers for each table, readable in Excel.

The original fixed profile fields remain supported. The new structured record is included in the existing One Brain profile snapshot; old snapshots without it remain readable. Automated checks cover source grounding, named family members, preference corrections, trip/lasting separation, isolation, exact snapshot restoration and erasure. These checks do not establish production readiness or physical mobile/voice quality.

The repository is a single-host sandbox implementation. Excel is not the runtime database. Production hosting, cross-device identity/account linking, and migration to a managed database remain separate deployment work; this schema provides a concrete starting point without changing the live demo.
