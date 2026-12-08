"""Storage diagnostics must stay scoped to the configured root and permissions."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.app.services import storage
from backend.tests.test_recordings import client, settings, sign_in


def test_storage_endpoints_require_auth_and_write_header(client, settings):
    assert client.get('/api/storage').status_code == 401
    assert client.post('/api/storage/check', headers={'X-VMS-Request': '1'}).status_code == 401
    sign_in(client)
    before = set(settings['storage'].iterdir())
    response = client.get('/api/storage')
    assert response.status_code == 200
    assert response.json()['write_verified'] is None
    assert client.post('/api/storage/check').status_code == 403
    response = client.post('/api/storage/check', headers={'X-VMS-Request': '1'})
    assert response.status_code == 200
    assert response.json()['write_verified'] is True
    assert response.json()['recording_path'] == str(settings['storage'])
    assert set(settings['storage'].iterdir()) == before


@pytest.mark.parametrize('role,read_status', [('viewer', 403), ('administrator', 200)])
def test_storage_check_requires_settings_permission(client, role, read_status):
    sign_in(client)
    headers = {'X-VMS-Request': '1'}
    created = client.post('/api/users', headers=headers, json={
        'full_name': 'Storage Test', 'username': 'storage-test',
        'email': 'storage@example.com', 'password': 'storage-test-password', 'role_id': role,
    })
    assert created.status_code == 201
    client.post('/api/auth/logout', headers=headers)
    assert client.post('/api/auth/login', headers=headers, json={
        'username': 'storage-test', 'password': 'storage-test-password',
    }).status_code == 200
    assert client.get('/api/storage').status_code == read_status
    assert client.post('/api/storage/check', headers=headers).status_code == 403


@pytest.mark.parametrize('operation', ['disk_usage', 'TemporaryFile'])
def test_storage_failure_is_sanitized(settings, monkeypatch, operation):
    def unavailable(*args, **kwargs):
        raise PermissionError('private server path and credentials')
    monkeypatch.setattr(storage.shutil if operation == 'disk_usage' else storage, operation, unavailable)
    with pytest.raises(HTTPException) as error:
        storage.recording_storage_status(settings, check_write=True)
    assert error.value.status_code == 503
    assert 'private server path' not in error.value.detail


def test_storage_capacity_respects_recording_reserve(settings, monkeypatch):
    settings.update(min_free_bytes=100, storage_label='NAS archive', storage_kind='volume',
                    database_url='postgresql+psycopg://vms:secret-pw@10.0.0.5:5432/intelligent_vms')
    monkeypatch.setattr(storage.shutil, 'disk_usage', lambda _: SimpleNamespace(total=1000, used=900, free=100))
    result = storage.recording_storage_status(settings)
    assert result['space_available'] is False
    assert result['label'] == 'NAS archive'
    assert result['kind'] == 'volume'
    assert result['used_percent'] == 90.0
    assert result['low_space_warning'] is True
    assert result['database'] == {
        'backend': 'postgresql', 'host': '10.0.0.5', 'port': 5432,
        'name': 'intelligent_vms', 'bundled': False, 'status': 'unknown',
    }
    assert 'secret-pw' not in str(result)
