# Environment settings for the Robot feature suites, the way teams keep them in a Python variable file.
# The agent reads plain values from this file as text and never runs it (agent/robot-pyvars.ts).
import os
from datetime import date

ENV = os.getenv("SHOP_ENV", "qa")
BASE_URL = os.getenv("SHOP_BASE_URL", "http://localhost:4000")
AUTH_TOKEN = os.getenv("LOCAL_API_AUTH_VALUE")
API_VERSION = "v1"
USER_AGENT = f"robot-suite/{API_VERSION} ({ENV})"
NEW_USER_EMAIL = "robot.user@example.com"
NEW_USER_PASSWORD = "Robot-Pass-2026!"
MISSING_PRODUCT_ID = 999999
CATEGORIES = ["kitchen", "home", "shoes"]
TODAY = date.today().isoformat()


def get_variables(env="qa"):
    return {"ENV": env}
