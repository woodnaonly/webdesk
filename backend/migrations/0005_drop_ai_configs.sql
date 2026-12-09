-- Drop deprecated AI user settings/config tables for backward compatibility with existing databases
DROP TABLE IF EXISTS ai_user_settings;
DROP TABLE IF EXISTS user_ai_configs;
