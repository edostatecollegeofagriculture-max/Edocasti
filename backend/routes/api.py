from backend.routes.api_core import api_bp
import backend.routes.api_records  # noqa: F401  # Registers remaining routes onto api_bp

__all__ = ['api_bp']
