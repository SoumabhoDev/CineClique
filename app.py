from flask import Flask, jsonify, request, render_template
from neo4j import GraphDatabase
import os
import requests as http_requests
import json
import time

app = Flask(__name__)
# ── Neo4j connection ──────────────────────────────────────────────────────────
NEO4J_URI = os.environ.get("NEO4J_URI", "bolt://localhost:7687")
NEO4J_USER = os.environ.get("NEO4J_USER", "neo4j")
NEO4J_PASSWORD = os.environ.get("NEO4J_PASSWORD", "12345678")

# ── OMDB & TMDB config ──────────────────────────────────────────────────────────
OMDB_API_KEY = os.environ.get("OMDB_API_KEY", "cc4a1082")
OMDB_BASE    = "http://www.omdbapi.com/"

TMDB_API_KEY = os.environ.get("TMDB_API_KEY", "68d3ff03c9c7de88b17c37a334ce306e")
TMDB_BASE    = "https://api.themoviedb.org/3"
TMDB_IMG     = "https://image.tmdb.org/t/p/w500"

# ── In-process poster cache: {movie_id: {"url": str|None, "ts": float}} ──────
# Persisted to disk so restarts don't blow the TMDB quota.
POSTER_CACHE_FILE = os.path.join(os.path.dirname(__file__), "poster_cache.json")
POSTER_CACHE_TTL  = 60 * 60 * 24 * 30   # 30 days

def _load_cache():
    if os.path.exists(POSTER_CACHE_FILE):
        try:
            with open(POSTER_CACHE_FILE) as f:
                return json.load(f)
        except Exception:
            pass
    return {}

def _save_cache(cache):
    try:
        with open(POSTER_CACHE_FILE, "w") as f:
            json.dump(cache, f)
    except Exception:
        pass

_poster_cache = _load_cache()
# Load movieId → tmdbId mapping from links.csv
import csv as _csv
_TMDB_ID_MAP = {}
_links_path = os.path.join(os.path.dirname(__file__), "links.csv")
if os.path.exists(_links_path):
    with open(_links_path) as f:
        for row in _csv.DictReader(f):
            if row.get("tmdbId"):
                _TMDB_ID_MAP[str(int(float(row["movieId"])))] = row["tmdbId"]

driver = GraphDatabase.driver(NEO4J_URI, auth=(NEO4J_USER, NEO4J_PASSWORD))


def run_query(query, params=None):
    with driver.session() as session:
        result = session.run(query, params or {})
        return [record.data() for record in result]


# ── Routes ──────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/poster", methods=["GET"])
def get_poster():
    """
    Return poster URL for a movie.
    Strategy (in order, stops at first hit):
      1. Server-side disk cache  (30-day TTL)
      2. Search OMDB by movie_id  (id field maps to IMDb movie id)
      3. Fall back to OMDB search by title
    Always returns JSON: {"url": "https://..." | null}
    """
    movie_id = request.args.get("id", "").strip()
    title    = request.args.get("title", "").strip()
    if not movie_id and not title:
        return jsonify({"url": None})

    cache_key = movie_id or f"title:{title}"
    now = time.time()

    # 1. Check disk cache
    cached = _poster_cache.get(cache_key)
    if cached and (now - cached.get("ts", 0)) < POSTER_CACHE_TTL:
        return jsonify({"url": cached["url"]})

    if not OMDB_API_KEY:
        return jsonify({"url": None, "error": "OMDB_API_KEY not set"})

    poster_url = None

    # Search OMDB by movie title
    if title:
        try:
            r = http_requests.get(
                OMDB_BASE,
                params={"apikey": OMDB_API_KEY, "t": title, "type": "movie"},
                timeout=5,
            )
            if r.ok:
                data = r.json()
                if data.get("Poster") and data.get("Poster") != "N/A":
                    poster_url = data.get("Poster")
        except Exception:
            print("omdb error")

    # Fallback 1: Try direct TMDB movie lookup by id
    if not poster_url and TMDB_API_KEY:
        tmdb_id = _TMDB_ID_MAP.get(str(int(float(movie_id))), movie_id) if movie_id else movie_id
        if tmdb_id:
            try:
                r = http_requests.get(
                    f"{TMDB_BASE}/movie/{tmdb_id}",
                    params={"api_key": TMDB_API_KEY},
                    timeout=5,
                )
                if r.ok:
                    path = r.json().get("poster_path")
                    if path:
                        poster_url = f"{TMDB_IMG}{path}"
            except Exception:
                pass

    # Fallback 2: Try TMDB title search
    if not poster_url and TMDB_API_KEY and title:
        try:
            r = http_requests.get(
                f"{TMDB_BASE}/search/movie",
                params={"api_key": TMDB_API_KEY, "query": title, "page": 1},
                timeout=5,
            )
            if r.ok:
                results = r.json().get("results", [])
                if results:
                    path = results[0].get("poster_path")
                    if path:
                        poster_url = f"{TMDB_IMG}{path}"
        except Exception:
            pass

    # Write to cache regardless (even None, so we don't re-hit TMDB for missing)
    _poster_cache[cache_key] = {"url": poster_url, "ts": now}
    _save_cache(_poster_cache)

    return jsonify({"url": poster_url})


@app.route("/api/movies", methods=["GET"])
def get_movies():
    """List movies with optional search, genre filter, sort."""
    search = request.args.get("search", "").strip()
    genre = request.args.get("genre", "").strip()
    sort = request.args.get("sort", "rating")  # rating | title | rating_count
    limit = int(request.args.get("limit", 20))

    where_clauses = ["m:Movie"]
    if search:
        where_clauses.append("toLower(m.title) CONTAINS toLower($search)")
    if genre:
        where_clauses.append(
            "EXISTS { MATCH (m)-[:genre_is]->(g:Genre) WHERE g.genres CONTAINS $genre }"
        )

    where_str = " AND ".join(where_clauses)
    order_map = {
        "rating": "m.rating DESC",
        "title": "m.title ASC",
        "rating_count": "m.rating_count DESC",
        "budget": "m.budget DESC",
    }
    order = order_map.get(sort, "m.rating DESC")

    query = f"""
    MATCH (m:Movie)
    WHERE {where_str}
    OPTIONAL MATCH (m)-[:genre_is]->(g:Genre)
    OPTIONAL MATCH (m)-[:original_language]->(l:Language)
    RETURN m.id AS id,
           m.title AS title,
           m.rating AS rating,
           m.rating_count AS rating_count,
           m.budget AS budget,
           g.genres AS genres_raw,
           l.original_language AS language
    ORDER BY {order}
    LIMIT $limit
    """
    rows = run_query(query, {"search": search, "genre": genre, "limit": limit})
    movies = []
    for r in rows:
        genres = parse_genres(r.get("genres_raw"))
        movies.append({
            "id": r["id"],
            "title": r["title"],
            "rating": r["rating"],
            "rating_count": int(r["rating_count"]) if r["rating_count"] else 0,
            "budget": int(r["budget"]) if r["budget"] else 0,
            "genres": genres,
            "language": r["language"],
        })
    return jsonify(movies)


@app.route("/api/movies/<int:movie_id>", methods=["GET"])
def get_movie_detail(movie_id):
    """Full detail for a single movie including cast, crew, similar movies."""
    query = """
    MATCH (m:Movie {id: $id})
    OPTIONAL MATCH (m)-[:genre_is]->(g:Genre)
    OPTIONAL MATCH (m)-[:original_language]->(l:Language)
    OPTIONAL MATCH (m)-[:produced_by]->(pc:ProductionCompany)
    OPTIONAL MATCH (a:Actor)-[:acted_in]->(m)
    OPTIONAL MATCH (c:Crew)-[:worked_in]->(m)
    RETURN m.id AS id,
           m.title AS title,
           m.rating AS rating,
           m.rating_count AS rating_count,
           m.budget AS budget,
           m.community_id AS community_id,
           g.genres AS genres_raw,
           l.original_language AS language,
           pc.production_companies AS production_companies_raw,
           collect(DISTINCT a.name) AS actors,
           collect(DISTINCT c.name) AS crew
    """
    rows = run_query(query, {"id": movie_id})
    if not rows:
        return jsonify({"error": "Movie not found"}), 404

    r = rows[0]
    movie = {
        "id": r["id"],
        "title": r["title"],
        "rating": r["rating"],
        "rating_count": int(r["rating_count"]) if r["rating_count"] else 0,
        "budget": int(r["budget"]) if r["budget"] else 0,
        "genres": parse_genres(r.get("genres_raw")),
        "language": r["language"],
        "production_companies": parse_production_companies(r.get("production_companies_raw")),
        "actors": [a for a in r["actors"] if a],
        "crew": [c for c in r["crew"] if c],
        "community_id": r["community_id"],
    }

    # Similar movies via shared community_id (graph community = thematic cluster)
    similar_query = """
    MATCH (m:Movie {id: $id})
    MATCH (similar:Movie)
    WHERE similar.community_id = m.community_id AND similar.id <> $id
    RETURN similar.id AS id, similar.title AS title, similar.rating AS rating
    ORDER BY similar.rating DESC
    LIMIT 6
    """
    similar = run_query(similar_query, {"id": movie_id})
    movie["similar"] = similar

    return jsonify(movie)


@app.route("/api/genres", methods=["GET"])
def get_genres():
    """All distinct genre names."""
    query = "MATCH (g:Genre) RETURN g.genres AS genres_raw"
    rows = run_query(query)
    genre_set = set()
    for r in rows:
        genres = parse_genres(r.get("genres_raw"))
        genre_set.update(genres)
    return jsonify(sorted(list(genre_set)))


@app.route("/api/recommend", methods=["GET"])
def recommend():
    """
    Recommendation engine using graph traversal:
    Given a movie id, find movies linked via shared actors, genres, crew,
    or community membership. Score by number of shared connections.
    """
    movie_id = request.args.get("id", type=float)
    if not movie_id:
        return jsonify({"error": "id required"}), 400

    query = """
    MATCH (m:Movie {id: $id})

    // Shared actors
    OPTIONAL MATCH (m)<-[:acted_in]-(a:Actor)-[:acted_in]->(rec:Movie)
    WHERE rec.id <> $id
    WITH m, rec, count(DISTINCT a) AS shared_actors

    // Shared genre nodes
    OPTIONAL MATCH (m)-[:genre_is]->(g:Genre)<-[:genre_is]-(rec2:Movie)
    WHERE rec2.id <> $id
    WITH m, rec, shared_actors, rec2, count(DISTINCT g) AS shared_genres

    // Shared crew
    OPTIONAL MATCH (m)<-[:worked_in]-(c:Crew)-[:worked_in]->(rec3:Movie)
    WHERE rec3.id <> $id

    WITH m,
         CASE WHEN rec IS NOT NULL THEN rec
              WHEN rec2 IS NOT NULL THEN rec2
              ELSE rec3 END AS candidate,
         coalesce(shared_actors, 0) * 3
           + coalesce(shared_genres, 0) * 2
           + 1 AS score

    WHERE candidate IS NOT NULL AND candidate.id <> $id

    OPTIONAL MATCH (candidate)-[:genre_is]->(cg:Genre)
    RETURN DISTINCT
           candidate.id AS id,
           candidate.title AS title,
           candidate.rating AS rating,
           candidate.rating_count AS rating_count,
           max(score) AS score,
           cg.genres AS genres_raw
    ORDER BY score DESC, candidate.rating DESC
    LIMIT 8
    """
    rows = run_query(query, {"id": movie_id})
    results = []
    for r in rows:
        results.append({
            "id": r["id"],
            "title": r["title"],
            "rating": r["rating"],
            "rating_count": int(r["rating_count"]) if r["rating_count"] else 0,
            "score": r["score"],
            "genres": parse_genres(r.get("genres_raw")),
        })
    return jsonify(results)


@app.route("/api/actors", methods=["GET"])
def get_actors():
    """Search actors and their movies."""
    name = request.args.get("name", "").strip()
    if not name:
        return jsonify([])
    query = """
    MATCH (a:Actor)-[:acted_in]->(m:Movie)
    WHERE toLower(a.name) CONTAINS toLower($name)
    RETURN a.name AS actor,
           collect({id: m.id, title: m.title, rating: m.rating}) AS movies
    LIMIT 10
    """
    return jsonify(run_query(query, {"name": name}))


@app.route("/api/stats", methods=["GET"])
def stats():
    """Dashboard stats."""
    q = """
    MATCH (m:Movie) WITH count(m) AS movies
    MATCH (a:Actor) WITH movies, count(a) AS actors
    MATCH (c:Crew)  WITH movies, actors, count(c) AS crew
    MATCH (g:Genre) WITH movies, actors, crew, count(g) AS genres
    RETURN movies, actors, crew, genres
    """
    rows = run_query(q)
    return jsonify(rows[0] if rows else {})


# ── Helpers ──────────────────────────────────────────────────────────────────

def parse_genres(raw):
    """Parse Neo4j genre string like [{'id':16,'name':'Animation'}, ...]"""
    if not raw:
        return []
    try:
        import ast
        items = ast.literal_eval(raw)
        return [item["name"] for item in items if "name" in item]
    except Exception:
        return []


def parse_production_companies(raw):
    if not raw:
        return []
    try:
        import ast
        items = ast.literal_eval(raw)
        return [item["name"] for item in items if "name" in item]
    except Exception:
        return []


if __name__ == "__main__":
    app.run(debug=True, port=5000)
