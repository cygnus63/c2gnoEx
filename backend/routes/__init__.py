"""Route registration for backend.main.create_app().

Each ``register_*_routes(app, ctx)`` function adds its routes directly to the app
with ``@app.get``/``@app.post`` (no APIRouter), exactly as create_app() did before.
create_app() calls them in an order that must match the original route
registration order (FastAPI/Starlette match routes first-registered first).
"""
