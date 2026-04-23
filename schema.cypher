// ═══════════════════════════════════════════════════════
// CineGraph — Neo4j Schema Constraints & Indexes
// Run these once in Neo4j Browser or cypher-shell
// ═══════════════════════════════════════════════════════

// Constraints
CREATE CONSTRAINT movie_id IF NOT EXISTS
  FOR (m:Movie) REQUIRE m.id IS UNIQUE;

CREATE CONSTRAINT actor_name IF NOT EXISTS
  FOR (a:Actor) REQUIRE a.name IS UNIQUE;

CREATE CONSTRAINT crew_name IF NOT EXISTS
  FOR (c:Crew) REQUIRE c.name IS UNIQUE;

// Indexes for fast lookup
CREATE INDEX movie_title IF NOT EXISTS FOR (m:Movie) ON (m.title);
CREATE INDEX movie_rating IF NOT EXISTS FOR (m:Movie) ON (m.rating);
CREATE INDEX movie_community IF NOT EXISTS FOR (m:Movie) ON (m.community_id);
CREATE INDEX actor_name_idx IF NOT EXISTS FOR (a:Actor) ON (a.name);

// ═══════════════════════════════════════════════════════
// Schema Overview (for reference):
//
// Nodes:
//   (:Movie    {id, title, rating, rating_count, budget, community_id})
//   (:Actor    {name, community_id})
//   (:Crew     {name, community_id})
//   (:Genre    {genres})              -- stores JSON array string
//   (:Language {original_language})
//   (:ProductionCompany {production_companies})  -- stores JSON array string
//
// Relationships:
//   (:Actor)-[:acted_in]->(:Movie)
//   (:Crew)-[:worked_in]->(:Movie)
//   (:Movie)-[:genre_is]->(:Genre)
//   (:Movie)-[:original_language]->(:Language)
//   (:Movie)-[:produced_by]->(:ProductionCompany)
// ═══════════════════════════════════════════════════════
