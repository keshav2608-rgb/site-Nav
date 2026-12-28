\getenv app_password APP_PASSWORD
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE sitenav LOGIN PASSWORD :'app_password';
GRANT USAGE, CREATE ON SCHEMA public TO sitenav;
