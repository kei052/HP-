"""履修ガチ勢: catalog API, university Google login and revision-safe sync.

School passwords are never handled here. Google ID tokens are verified with
Google Auth, and only recognized university Workspace accounts are accepted.
"""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
import urllib.parse
from http.cookies import SimpleCookie
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from main import catalog_get, catalog_post, InputError
from api.catalog import load_catalog, DataError

ROOT = Path(__file__).resolve().parent.parent
DB = Path(os.environ.get('RISHU_DB', str(Path(__file__).resolve().parent / 'users.sqlite3')))
CLIENT_ID = os.environ.get('GOOGLE_CLIENT_ID', '').strip()
STUDENT_DOMAIN = 'mail.meio-u.ac.jp'
WORKSPACE_DOMAIN = os.environ.get('GOOGLE_WORKSPACE_DOMAIN', STUDENT_DOMAIN).strip().lower()
PUBLIC_ORIGIN = os.environ.get('PUBLIC_ORIGIN', '').strip().rstrip('/')
KEYS = ('history','rishuDisplayName','rishuAvatarData','rishuTimetableV3',
        'lecturePlanPeriodsV2','qualificationPlansV2','lectureCandidates',
        'licensePlans','licenseCompleted')
STATE_LIMIT = 4_500_000
# localhost is shared between unrelated local projects. Use a unique cookie name.
SESSION_COOKIE = 'rishu_meio_session_v3'


def student_email(email):
    if not isinstance(email, str):
        return ''
    email = email.strip().lower()
    if len(email) > 254 or email.count('@') != 1:
        return ''
    local, domain = email.split('@')
    if domain != STUDENT_DOMAIN or not re.fullmatch(r'[a-z0-9][a-z0-9._+\-]{0,63}', local):
        return ''
    return email


def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB, timeout=15)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA busy_timeout=15000')
    db.execute('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,email TEXT UNIQUE,passhash TEXT,google_sub TEXT UNIQUE,created INTEGER)')
    fields = {row[1] for row in db.execute('PRAGMA table_info(users)')}
    if 'email_verified' not in fields:
        db.execute('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0')
        # Existing Google identities still need to present a fresh, verified university token.
    db.execute('CREATE TABLE IF NOT EXISTS sessions (tokenhash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS state (user_id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated INTEGER NOT NULL)')
    if 'revision' not in {row[1] for row in db.execute('PRAGMA table_info(state)')}:
        db.execute('ALTER TABLE state ADD COLUMN revision INTEGER NOT NULL DEFAULT 1')
    db.execute('CREATE TABLE IF NOT EXISTS throttle (key TEXT PRIMARY KEY,window_start INTEGER NOT NULL,attempts INTEGER NOT NULL)')
    db.commit()
    return db


def limit_request(db, key, limit=12, duration=600):
    now = int(time.time())
    row = db.execute('SELECT window_start,attempts FROM throttle WHERE key=?', (key,)).fetchone()
    if row and now - row[0] < duration:
        if row[1] >= limit:
            return False
        db.execute('UPDATE throttle SET attempts=attempts+1 WHERE key=?', (key,))
    else:
        db.execute('INSERT INTO throttle VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start,attempts=1', (key,now))
    db.commit()
    return True


@contextmanager
def db_session():
    db = connect()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def google_claims(credential):
    """Verify signed Google ID tokens. Only a verified school Workspace may sign in.

    Never accept a posted email, unhashed password, or unsigned decoded JWT.
    """
    if not CLIENT_ID or not isinstance(credential, str) or not (50 <= len(credential) <= 12000):
        raise ValueError('Google認証の設定または認証情報が不正です')
    try:
        from google.oauth2 import id_token
        from google.auth.transport import requests as google_requests
    except ImportError as exc:
        raise RuntimeError('認証ライブラリがありません。pip install -r backend/requirements.txt を実行してください') from exc
    claims = id_token.verify_oauth2_token(credential, google_requests.Request(), CLIENT_ID)
    if (claims.get('aud') != CLIENT_ID or
        claims.get('iss') not in ('accounts.google.com', 'https://accounts.google.com') or
        int(claims.get('exp', 0)) <= int(time.time()) or
        claims.get('email_verified') not in ('true', True)):
        raise ValueError('Google IDトークンが無効です')
    email = student_email(claims.get('email', ''))
    if not email or str(claims.get('hd', '')).lower() != WORKSPACE_DOMAIN or not claims.get('sub'):
        raise ValueError('名桜大学のGoogle Workspaceアカウントのみ利用できます')
    return str(claims['sub']), email


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        # Never include credentials or query strings in access logs.
        if args and isinstance(args[0], str):
            parts = args[0].split(' ')
            if len(parts) >= 2:
                parts[1] = parts[1].split('?',1)[0]
                args = (' '.join(parts),) + args[1:]
        super().log_message(fmt, *args)

    def send_json(self, status, obj, cookie=None):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Length',str(len(body)))
        if cookie:
            self.send_header('Set-Cookie',cookie)
        self.end_headers()
        self.wfile.write(body)

    def payload(self):
        if 'application/json' not in self.headers.get('Content-Type','').lower():
            return None
        try:
            size = int(self.headers.get('Content-Length','0'))
            if not 1 <= size <= STATE_LIMIT:
                return None
            data = json.loads(self.rfile.read(size))
            return data if isinstance(data,dict) else None
        except (ValueError,UnicodeDecodeError,TypeError):
            return None

    def same_origin(self):
        origin = self.headers.get('Origin','')
        if origin:
            incoming = urlsplit(origin)
            # Host is preserved by common reverse proxies and must match the browser Origin.
            expected = urlsplit(PUBLIC_ORIGIN) if PUBLIC_ORIGIN else None
            if expected:
                if (incoming.scheme, incoming.netloc.lower()) != (expected.scheme, expected.netloc.lower()):
                    return False
            elif incoming.netloc.lower() != self.headers.get('Host','').lower() or incoming.scheme not in ('http','https'):
                return False
        if self.headers.get('Sec-Fetch-Site','') == 'cross-site':
            return False
        return True

    def token(self):
        raw = self.headers.get('Cookie', '')
        cookie = SimpleCookie()
        try:
            cookie.load(raw)
            if SESSION_COOKIE in cookie:
                return cookie[SESSION_COOKIE].value
        except Exception:
            pass
        # A malformed unrelated cookie must not hide this app's session cookie.
        match = re.search(r'(?:^|;\s*)' + re.escape(SESSION_COOKIE) +
                          r'=([A-Za-z0-9_-]{40,120})(?:;|$)', raw)
        return match.group(1) if match else None

    def current(self, db):
        token = self.token()
        if not token: return None
        return db.execute('SELECT u.id,u.email FROM sessions s JOIN users u ON s.user_id=u.id '
                          'WHERE s.tokenhash=? AND s.expires>? AND u.email_verified=1 AND u.google_sub IS NOT NULL',
                          (hashlib.sha256(token.encode()).hexdigest(),int(time.time()))).fetchone()

    def local_session_diagnostic(self, db):
        """Debug localhost sign-in without exposing session secrets or emails."""
        token = self.token()
        if not token:
            return {'cookieReceived': False, 'sessionFound': False,
                    'accountEligible': False, 'reason': 'cookie_missing'}
        row = db.execute(
            'SELECT s.expires,u.email_verified,u.google_sub '
            'FROM sessions s LEFT JOIN users u ON u.id=s.user_id '
            'WHERE s.tokenhash=?',
            (hashlib.sha256(token.encode()).hexdigest(),)
        ).fetchone()
        if not row:
            return {'cookieReceived': True, 'sessionFound': False,
                    'accountEligible': False, 'reason': 'session_unknown'}
        if row[0] <= int(time.time()):
            reason = 'session_expired'
        elif row[1] != 1 or not row[2]:
            reason = 'account_unverified'
        else:
            reason = 'ok'
        return {'cookieReceived': True, 'sessionFound': True,
                'accountEligible': reason == 'ok', 'reason': reason}

    def secure_suffix(self):
        return '; Secure' if PUBLIC_ORIGIN.startswith('https://') else ''

    def is_local_request(self):
        host = self.headers.get('Host','').split(':')[0].lower()
        return host in ('127.0.0.1','localhost','[::1]')

    def auth_transport_ok(self):
        # Google credentials and cookies may only travel over HTTPS in production.
        return PUBLIC_ORIGIN.startswith('https://') or self.is_local_request()

    def renew_if_needed(self, db):
        """Sliding 30-day session: normal visits avoid repeated login challenges."""
        token = self.token()
        if not token: return None
        now = int(time.time())
        row = db.execute('SELECT expires FROM sessions WHERE tokenhash=?',
                         (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
        if not row or row[0] - now >= 15*86400: return None
        db.execute('UPDATE sessions SET expires=? WHERE tokenhash=?',
                   (now + 30*86400, hashlib.sha256(token.encode()).hexdigest()))
        db.commit()
        return (SESSION_COOKIE+'='+token+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000'
                + self.secure_suffix())

    def login(self, db, uid):
        token = secrets.token_urlsafe(40)
        db.execute('INSERT INTO sessions VALUES(?,?,?)',
                   (hashlib.sha256(token.encode()).hexdigest(),uid,int(time.time())+30*86400))
        db.commit()
        self.send_json(200,{'ok':True},
                       SESSION_COOKIE+'='+token+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000'+self.secure_suffix())

    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ('/api/catalog','/catalog','/courses','/jobs','/qualifications') or any(path.startswith(p) for p in ('/courses/','/jobs/','/qualifications/')):
            try: status, data = catalog_get(path,load_catalog())
            except DataError: return self.send_json(500,{'error':'データを読み込めません'})
            return self.send_json(status,data)
        if path == '/api/config':
            return self.send_json(200,{'googleClientId':CLIENT_ID,'studentEmailDomain':STUDENT_DOMAIN,
                                       'emailRegistrationAvailable':False})
        if path.startswith('/api/'):
            with db_session() as db:
                user = self.current(db)
                if path == '/api/session-check':
                    if not self.is_local_request():
                        return self.send_json(404, {'error': 'not found'})
                    return self.send_json(200, self.local_session_diagnostic(db))
                if path == '/api/me':
                    return self.send_json(200,{'authenticated':bool(user),
                                               'user':{'id':user[0],'email':user[1]} if user else None},
                                          self.renew_if_needed(db) if user else None)
                if path == '/api/state':
                    if not user: return self.send_json(401,{'error':'ログインしてください'})
                    row = db.execute('SELECT payload,revision,updated FROM state WHERE user_id=?',(user[0],)).fetchone()
                    return self.send_json(200,{'state':json.loads(row[0]) if row else {},
                                               'revision':row[1] if row else 0,
                                               'updatedAt':row[2] if row else None})
            return self.send_json(404,{'error':'not found'})
        # Do not serve databases, credentials, backend sources or hidden files.
        segments = Path(urllib.parse.unquote(path)).parts
        if ('backend' in segments or any(part.startswith('.') for part in segments) or
            path.endswith(('.sqlite3','.sqlite3-wal','.sqlite3-shm','.py','.pyc','.env','.db'))):
            return self.send_json(403,{'error':'Forbidden'})
        return super().do_GET()

    def do_POST(self):
        path = urlsplit(self.path).path
        if not self.same_origin():
            return self.send_json(403,{'error':'他サイトからの操作は許可されていません'})
        data = self.payload()
        if data is None:
            return self.send_json(400,{'error':'JSON形式のデータを送信してください'})
        if path in ('/diagnosis','/simulation'):
            try: status, result = catalog_post(path,data,load_catalog())
            except InputError as e: return self.send_json(400,{'error':str(e)})
            except DataError: return self.send_json(500,{'error':'データを読み込めません'})
            return self.send_json(status,result)
        if not path.startswith('/api/'):
            return self.send_json(404,{'error':'not found'})
        with db_session() as db:
            user = self.current(db)
            # Old email-password and emailed-code flows are intentionally disabled.
            # University credentials belong only in Google's official login page.
            if path in ('/api/register','/api/login','/api/verify-email',
                        '/api/resend-verification','/api/link-google'):
                return self.send_json(410,{'error':'大学Googleアカウントでログインしてください。マイページから利用できます。'})
            if path == '/api/google':
                if not CLIENT_ID:
                    return self.send_json(503,{'error':'Google認証はまだ設定されていません。管理者に確認してください'})
                if not self.auth_transport_ok():
                    return self.send_json(403,{'error':'公開時のGoogleログインにはHTTPS接続が必要です'})
                if not limit_request(db,'google-ip:'+self.client_address[0],30):
                    return self.send_json(429,{'error':'ログインの試行回数が多すぎます'})
                try: sub,email = google_claims(data.get('credential'))
                except RuntimeError as e:
                    return self.send_json(503,{'error':str(e)})
                except Exception:
                    return self.send_json(401,{'error':'名桜大学のGoogleアカウントでログインしてください'})
                row = db.execute('SELECT id,email FROM users WHERE google_sub=?',(sub,)).fetchone()
                if row:
                    if row[1] != email:
                        return self.send_json(409,{'error':'大学メールアドレスの変更は管理者にご相談ください'})
                    db.execute('UPDATE users SET email_verified=1 WHERE id=?',(row[0],));db.commit()
                    return self.login(db,row[0])
                # Migrate prior verified email-only records after Google proves
                # ownership of the SAME university mailbox (no new password).
                row = db.execute('SELECT id,google_sub FROM users WHERE email=?',(email,)).fetchone()
                if row:
                    if row[1] and row[1] != sub:
                        return self.send_json(409,{'error':'この大学メールは別のGoogleアカウントに連携されています'})
                    db.execute('UPDATE users SET google_sub=?,email_verified=1 WHERE id=?',(sub,row[0]))
                    db.commit()
                    return self.login(db,row[0])
                uid=secrets.token_hex(16)
                try:
                    db.execute('INSERT INTO users(id,email,passhash,google_sub,created,email_verified) VALUES(?,?,?,?,?,1)',
                               (uid,email,None,sub,int(time.time())))
                    db.commit()
                except sqlite3.IntegrityError:
                    return self.send_json(409,{'error':'同じ大学アカウントで再度お試しください'})
                return self.login(db,uid)
            if path == '/api/logout':
                token=self.token()
                if token:
                    db.execute('DELETE FROM sessions WHERE tokenhash=?',(hashlib.sha256(token.encode()).hexdigest(),))
                    db.commit()
                return self.send_json(200,{'ok':True},SESSION_COOKIE+'=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'+self.secure_suffix())
            if path == '/api/state':
                if not user:return self.send_json(401,{'error':'ログインしてください'})
                state=data.get('state')
                revision=data.get('baseRevision')
                if (not isinstance(state,dict) or any(k not in KEYS or not isinstance(v,str) for k,v in state.items()) or
                    type(revision) is not int or revision<0 or
                    len(json.dumps(state,ensure_ascii=False).encode('utf-8'))>STATE_LIMIT-100):
                    return self.send_json(400,{'error':'同期データの形式またはサイズが不正です'})
                encoded=json.dumps(state,ensure_ascii=False)
                now=int(time.time())
                if revision == 0:
                    try:
                        db.execute('INSERT INTO state(user_id,payload,updated,revision) VALUES(?,?,?,1)',
                                   (user[0],encoded,now))
                        db.commit()
                        return self.send_json(200,{'ok':True,'revision':1})
                    except sqlite3.IntegrityError:
                        db.rollback()
                else:
                    result=db.execute('UPDATE state SET payload=?,updated=?,revision=revision+1 WHERE user_id=? AND revision=?',
                                      (encoded,now,user[0],revision))
                    if result.rowcount==1:
                        db.commit()
                        return self.send_json(200,{'ok':True,'revision':revision+1})
                    db.rollback()
                current=db.execute('SELECT revision FROM state WHERE user_id=?',(user[0],)).fetchone()
                return self.send_json(409,{'error':'ほかの端末でデータが更新されています。同期方法を選択してください',
                                           'revision':current[0] if current else 0})
        return self.send_json(404,{'error':'not found'})


if __name__ == '__main__':
    connect().close()
    port=int(os.environ.get('PORT','8000'))
    host=os.environ.get('HOST','127.0.0.1')
    print('履修ガチ勢: http://'+host+':'+str(port)+'/index.html', flush=True)
    ThreadingHTTPServer((host,port),Handler).serve_forever()
