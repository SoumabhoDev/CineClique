# 🎬 CineGraph — Movie Recommendation App

A full-stack movie recommendation app using **Vanilla JS + Flask + Neo4j**.  
Recommendations are powered by graph traversal — actor networks, genre clusters, and community detection.

---

## Project Structure

```
movie-rec/
├── app.py                # Flask backend + Neo4j queries
├── requirements.txt      # Python dependencies
├── .env.example          # Environment variable template
├── schema.cypher         # Neo4j constraints & indexes
├── templates/
│   └── index.html        # Single-page HTML template
└── static/
    ├── css/style.css     # Cinematic dark UI styles
    └── js/app.js         # Vanilla JS frontend
```

---

## Quick Start

### 1. Install dependencies
```bash
pip install -r requirements.txt
```

### 2. Configure Neo4j
```bash
cp .env.example .env
# Edit .env with your Neo4j URI, user, and password
```

### 3. Set up Neo4j schema
Run `schema.cypher` in Neo4j Browser or cypher-shell:
```bash
cypher-shell -u neo4j -p your_password < schema.cypher
```

### 4. Run the app
```bash
# Load .env automatically
export $(cat .env | xargs)
python app.py
```

Visit **http://localhost:5000**

---

## Neo4j Schema

| Node Label | Key Properties |
|---|---|
| `Movie` | `id`, `title`, `rating`, `rating_count`, `budget`, `community_id` |
| `Actor` | `name`, `community_id` |
| `Crew` | `name`, `community_id` |
| `Genre` | `genres` (JSON array string) |
| `Language` | `original_language` |
| `ProductionCompany` | `production_companies` (JSON array string) |

| Relationship | Meaning |
|---|---|
| `(Actor)-[:acted_in]->(Movie)` | Actor appeared in movie |
| `(Crew)-[:worked_in]->(Movie)` | Crew worked on movie |
| `(Movie)-[:genre_is]->(Genre)` | Movie's genre(s) |
| `(Movie)-[:original_language]->(Language)` | Movie's language |
| `(Movie)-[:produced_by]->(ProductionCompany)` | Production studio |

---

## API Endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/movies` | GET | List movies (search, genre, sort, limit params) |
| `/api/movies/<id>` | GET | Movie detail + similar movies |
| `/api/recommend?id=<id>` | GET | Graph-based recommendations |
| `/api/genres` | GET | All distinct genres |
| `/api/actors?name=<q>` | GET | Actor search with their movies |
| `/api/stats` | GET | Node counts for dashboard |

---

## Recommendation Algorithm

Given a movie, the recommendation engine finds related movies by:
1. **Shared actors** (weight: 3) — movies with the most common cast
2. **Shared genres** (weight: 2) — movies in the same genre cluster
3. **Shared crew** (weight: 1) — movies by the same director/crew
4. **Community cluster** — movies in the same graph community (`community_id`)

Results are ranked by weighted score then by rating.
