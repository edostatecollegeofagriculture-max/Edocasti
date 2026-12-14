import os
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS

from backend.db import db, utc_now_iso
from backend.neon import is_postgres_configured, test_postgres_connection
from backend.routes.api import api_bp
from backend.routes.documents_v2 import documents_v2_bp
from backend.routes.fees import fees_bp
from backend.routes.progression import progression_bp


def create_app() -> Flask:
    db.initialize_persistent_store()

    app = Flask(__name__, static_folder=None)
    app.config['MAX_CONTENT_LENGTH'] = 16 * 1024 * 1024  # 16MB upload limit
    app.url_map.strict_slashes = False

    raw_origins = os.environ.get('CORS_ORIGIN', '')
    allowed_origins = [origin.strip() for origin in raw_origins.split(',') if origin.strip()]
    if allowed_origins:
        CORS(
            app,
            origins=allowed_origins,
            methods=['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allow_headers=['Authorization', 'Content-Type', 'Idempotency-Key'],
            vary_header=True,
        )
    else:
        CORS(
            app,
            origins=[
                'http://localhost:3000',
                'http://127.0.0.1:3000',
                'http://localhost:5173',
                'http://127.0.0.1:5173',
            ],
            methods=['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allow_headers=['Authorization', 'Content-Type', 'Idempotency-Key'],
            vary_header=True,
        )

    app.register_blueprint(api_bp, url_prefix='/api/v1')
    app.register_blueprint(progression_bp, url_prefix='/api/v1/academic-progression')
    app.register_blueprint(documents_v2_bp, url_prefix='/api/v1/documents-v2')
    app.register_blueprint(fees_bp, url_prefix='/api/v1/fees')

    @app.get('/api/health')
    def health():
        if is_postgres_configured():
            connected = test_postgres_connection()
            if connected:
                return jsonify({
                    'status': 'UP',
                    'database': 'CONNECTED',
                    'service': 'EDOCASTI College Portal API',
                    'timestamp': utc_now_iso(),
                }), 200
            return jsonify({
                'status': 'DEGRADED',
                'database': 'UNAVAILABLE',
                'service': 'EDOCASTI College Portal API',
                'timestamp': utc_now_iso(),
            }), 503
        return jsonify({
            'status': 'UP',
            'database': 'LOCAL_JSON_STORE',
            'service': 'EDOCASTI College Portal API',
            'timestamp': utc_now_iso(),
        }), 200

    @app.route('/api/<path:_subpath>', methods=['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
    def api_not_found(_subpath: str):
        return jsonify({'success': False, 'message': 'API endpoint not found.'}), 404

    if os.environ.get('SERVE_FRONTEND', '').lower() == 'true':
        dist_dir = Path(os.getcwd()) / 'dist'

        @app.get('/')
        def serve_index():
            return send_from_directory(dist_dir, 'index.html')

        @app.get('/<path:asset_path>')
        def serve_frontend(asset_path: str):
            if asset_path.startswith('api/'):
                return jsonify({'success': False, 'message': 'API endpoint not found.'}), 404
            candidate = dist_dir / asset_path
            if candidate.is_file():
                return send_from_directory(dist_dir, asset_path)
            return send_from_directory(dist_dir, 'index.html')

    @app.errorhandler(413)
    def payload_too_large(_error):
        return jsonify({'success': False, 'message': 'Request payload exceeds 16MB limit.'}), 413

    return app
