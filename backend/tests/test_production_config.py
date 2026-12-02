"""Production startup rejects accidental development configuration."""
import os

import pytest

from backend.app.core import config


@pytest.fixture
def production_env(monkeypatch, tmp_path):
    monkeypatch.setattr(config, 'load_dotenv', lambda *a, **kw: None)
    for key in list(os.environ):
        if key.startswith(('VMS_', 'POSTGRES_', 'RECORDING_', 'AI_', 'MIN_FREE_', 'RETENTION_')) or key == 'DATABASE_URL':
            monkeypatch.delenv(key)
    values = {
        'VMS_ENVIRONMENT': 'production', 'VMS_OPERATOR_PASSWORD': 'test-password-long-enough',
        'VMS_SESSION_SECRET': 'test-secret-' * 5, 'VMS_SECURE_COOKIE': 'true',
        'VMS_SCHEMA_MANAGED': 'true', 'VMS_CAMERA_NETWORKS': '192.168.10.0/24',
        'DATABASE_URL': 'postgresql+psycopg://test:test@localhost/test',
        'RECORDING_STORAGE_PATH': str(tmp_path / 'recordings'),
    }
    for key, value in values.items():
        monkeypatch.setenv(key, value)
    return monkeypatch


@pytest.mark.parametrize('key,value,message', [
    ('VMS_SECURE_COOKIE', 'false', 'secure cookies'),
    ('DATABASE_URL', 'sqlite:///:memory:', 'PostgreSQL'),
    ('VMS_SCHEMA_MANAGED', 'false', 'managed migrations'),
    ('VMS_ENABLE_DOCS', 'true', 'API documentation'),
    ('VMS_CAMERA_NETWORKS', '', 'camera network'),
    ('VMS_CAMERA_NETWORKS', '0.0.0.0/0', 'camera network'),
    ('VMS_CAMERA_NETWORKS', '::/0', 'camera network'),
    ('VMS_ENVIRONMENT', 'prodution', 'VMS_ENVIRONMENT'),
])
def test_unsafe_production_configuration_fails_before_storage_creation(production_env, key, value, message):
    production_env.setenv(key, value)
    with pytest.raises(RuntimeError, match=message):
        config.load_settings()
    from pathlib import Path
    assert not Path(os.environ['RECORDING_STORAGE_PATH']).exists()


def test_production_configuration_accepted(production_env):
    settings = config.load_settings()
    assert settings['environment'] == 'production'
    assert settings['secure_cookie'] is True


def test_validation_may_explicitly_enable_docs(production_env):
    production_env.setenv('VMS_ENVIRONMENT', 'validation')
    production_env.setenv('VMS_ENABLE_DOCS', 'true')
    assert config.load_settings()['environment'] == 'validation'
