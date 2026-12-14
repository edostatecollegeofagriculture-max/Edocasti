import os

from dotenv import load_dotenv

load_dotenv(override=True)

from backend import create_app  # noqa: E402

app = create_app()

if __name__ == '__main__':
    port = int(os.environ.get('PORT') or os.environ.get('FLASK_PORT') or 5000)
    debug = os.environ.get('FLASK_DEBUG', '').lower() == 'true'
    print(f'[EDOCASTI Flask] API listening on http://0.0.0.0:{port}')
    app.run(host='0.0.0.0', port=port, debug=debug)
