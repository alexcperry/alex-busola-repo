
CREATE TABLE IF NOT EXISTS client_profiles (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 display_name TEXT, home_city TEXT, preferred_language TEXT, preferred_currency TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(tenant_id,client_id));
CREATE TABLE IF NOT EXISTS client_people (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, person_id TEXT NOT NULL,
 display_name TEXT, relationship TEXT, created_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,person_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_interactions (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, interaction_id TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('text','voice','sms','call','import')),
 trip_id TEXT, occurred_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,interaction_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_profile_facts (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, fact_id TEXT NOT NULL,
 person_id TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('identity','interest','hobby','bucket_list','travel_style','pace','food','accessibility','loyalty','communication','feedback','other')), attribute TEXT NOT NULL CHECK(length(attribute)<=100),
 value_json TEXT NOT NULL CHECK(json_valid(value_json)),
 scope TEXT NOT NULL CHECK(scope IN ('lasting','trip')), trip_id TEXT,
 source_quote TEXT NOT NULL, source_interaction_id TEXT NOT NULL, source_history_index INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('active','superseded','retracted')),
 superseded_by TEXT, observed_at TEXT NOT NULL,
 CHECK((scope='lasting' AND trip_id IS NULL) OR (scope='trip' AND trip_id IS NOT NULL)),
 PRIMARY KEY(tenant_id,client_id,fact_id),
 FOREIGN KEY(tenant_id,client_id,person_id) REFERENCES client_people ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,client_id,source_interaction_id) REFERENCES client_interactions ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS client_active_fact_key ON client_profile_facts
 (tenant_id,client_id,person_id,category,attribute,scope,COALESCE(trip_id,'')) WHERE status='active';
CREATE TABLE IF NOT EXISTS client_contacts (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, contact_id TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('email','sms','phone')),
 address TEXT NOT NULL, preference TEXT NOT NULL CHECK(preference IN ('unknown','preferred','declined')),
 source_quote TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,contact_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_trip_links (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, trip_id TEXT NOT NULL, linked_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,trip_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
