import { useEffect, useState, type FormEvent } from 'react';
import { getRedirectResult, GoogleAuthProvider, signInWithPopup, signInWithRedirect, type Auth, type UserCredential } from 'firebase/auth';
import { CheckCircle2, Loader2, Lock } from 'lucide-react';
import { authenticationError, initializeAuthentication, usesSameOriginAuth } from '../lib/auth';
import { DESKTOP_LOGIN_COLLECTION, DESKTOP_LOGIN_TTL_MS, desktopLoginDocumentId, desktopSignInRequest, normalizePairingCode, pairingCodeMatches, sealForDesktop } from '../lib/desktopAuth';

export { isDesktopSignInRequest } from '../lib/desktopAuth';

const DELIVERY_LIFETIME_MS = 10 * 60 * 1000;
const CONFIRMED_KEY = 'office23-desktop-login-confirmed';

function isConfirmed(publicKey: string) {
  try {
    return Boolean(publicKey) && window.sessionStorage.getItem(CONFIRMED_KEY) === publicKey;
  } catch {
    return false;
  }
}

function rememberConfirmed(publicKey: string | null) {
  try {
    if (publicKey) window.sessionStorage.setItem(CONFIRMED_KEY, publicKey);
    else window.sessionStorage.removeItem(CONFIRMED_KEY);
  } catch {
    return;
  }
}

type Request = { publicKey: string } | { failure: 'outdated' | 'invalid' };

function readRequest(): Request {
  try {
    return desktopSignInRequest(window.location);
  } catch (error) {
    return { failure: error instanceof Error && error.message === 'auth/desktop-outdated' ? 'outdated' : 'invalid' };
  }
}

async function deliver(auth: Auth, publicKey: string, idToken: string) {
  const { doc, getFirestore, serverTimestamp, setDoc, Timestamp } = await import('firebase/firestore');
  const envelope = await sealForDesktop(publicKey, idToken);
  const id = await desktopLoginDocumentId(publicKey);
  await setDoc(doc(getFirestore(auth.app), DESKTOP_LOGIN_COLLECTION, id), { ...envelope, createdAt: serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + DELIVERY_LIFETIME_MS) });
}

function deliveryError(failure: unknown) {
  const code = failure && typeof failure === 'object' && 'code' in failure ? String(failure.code) : '';
  if (code === 'permission-denied') return 'Yêu cầu đăng nhập này đã được dùng. Hãy bấm đăng nhập lại trong ứng dụng trên máy tính.';
  if (code === 'unavailable') return 'Không gửi được tài khoản về ứng dụng vì mất kết nối. Hãy kiểm tra mạng rồi thử lại.';
  return authenticationError(failure);
}

export function DesktopSignIn() {
  const [request] = useState(readRequest);
  const [auth, setAuth] = useState<Auth | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [expired, setExpired] = useState(false);
  const publicKey = 'publicKey' in request ? request.publicKey : '';
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [confirmed, setConfirmed] = useState(() => isConfirmed(publicKey));

  useEffect(() => {
    if (!publicKey) return;
    let active = true;
    initializeAuthentication().then(async (value) => {
      if (!active) return;
      setAuth(value);
      if (!usesSameOriginAuth()) return;
      setPending(true);
      try {
        const result = await getRedirectResult(value);
        if (!result || !active) return;
        if (!isConfirmed(publicKey)) {
          setError('Yêu cầu đăng nhập này chưa được xác nhận bằng mã ghép cặp. Hãy bấm đăng nhập lại trong ứng dụng trên máy tính.');
          return;
        }
        await complete(value, result);
      } catch (failure) {
        if (active) setError(deliveryError(failure));
      } finally {
        if (active) setPending(false);
      }
    }).catch((failure: unknown) => {
      if (active) setError(authenticationError(failure));
    });
    const timer = window.setTimeout(() => setExpired(true), DESKTOP_LOGIN_TTL_MS);
    return () => { active = false; window.clearTimeout(timer); };
  }, [publicKey]);

  const complete = async (current: Auth, result: UserCredential) => {
    const token = GoogleAuthProvider.credentialFromResult(result)?.idToken;
    if (!token) throw new Error('auth/invalid-credential');
    await deliver(current, publicKey, token);
    rememberConfirmed(null);
    setSentTo(result.user.email || result.user.displayName || 'Tài khoản Google');
  };

  const signIn = async () => {
    if (!auth || !publicKey || !confirmed || pending || expired || sentTo) return;
    setPending(true);
    setError('');
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      if (usesSameOriginAuth()) {
        await signInWithRedirect(auth, provider);
        return;
      }
      await complete(auth, await signInWithPopup(auth, provider));
    } catch (failure) {
      setError(deliveryError(failure));
    } finally {
      setPending(false);
    }
  };

  const confirmCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!publicKey || expired) return;
    if (await pairingCodeMatches(publicKey, code)) {
      rememberConfirmed(publicKey);
      setCodeError('');
      setConfirmed(true);
      return;
    }
    setCodeError('Mã chưa khớp với mã đang hiện trong ứng dụng. Hãy kiểm tra lại 6 số.');
  };

  const intro = 'failure' in request
    ? request.failure === 'outdated'
      ? 'Ứng dụng Office 23 trên máy tính đang dùng bản cũ.'
      : 'Yêu cầu đăng nhập không hợp lệ.'
    : expired ? 'Yêu cầu đăng nhập đã hết hạn.'
    : confirmed ? 'Chọn tài khoản Google để ứng dụng tự đăng nhập và đồng bộ tài liệu.'
    : 'Nhập mã ghép cặp đang hiện trong ứng dụng Office 23 trên máy tính.';

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="desktop-login-title" aria-describedby="desktop-login-intro">
        <header className="auth-head">
          <img className="auth-logo" src="/logo-icon-256.webp" alt="" width="64" height="64" />
          <div className="auth-title">
            <h1 id="desktop-login-title">Đăng nhập Office 23</h1>
            <p className="auth-intro" id="desktop-login-intro">{intro}</p>
          </div>
        </header>
        {'failure' in request ? (
          <p className="auth-error" role="alert">
            {request.failure === 'outdated'
              ? 'Hãy mở ứng dụng, đợi ứng dụng tự cập nhật lên bản mới rồi bấm đăng nhập lại.'
              : 'Hãy quay lại ứng dụng Office 23 và bấm đăng nhập lại.'}
          </p>
        ) : expired && !sentTo ? (
          <p className="auth-error" role="alert">Hãy quay lại ứng dụng Office 23 và bấm đăng nhập lại.</p>
        ) : sentTo ? (
          <div className="auth-done" role="status">
            <CheckCircle2 size={40} aria-hidden="true" />
            <strong>Đã đăng nhập</strong>
            <span>{sentTo} đang đồng bộ trong ứng dụng Office 23. Có thể đóng tab này.</span>
          </div>
        ) : !confirmed ? (
          <form className="auth-pairing" onSubmit={(event) => void confirmCode(event)}>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <label htmlFor="desktop-pairing-code">Mã ghép cặp</label>
            <input
              id="desktop-pairing-code"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={7}
              placeholder="000 000"
              value={code}
              aria-invalid={Boolean(codeError)}
              aria-describedby="desktop-pairing-help"
              onChange={(event) => {
                const digits = normalizePairingCode(event.target.value);
                setCode(digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits);
                setCodeError('');
              }}
            />
            {codeError && <p className="auth-error" role="alert">{codeError}</p>}
            <small id="desktop-pairing-help">Mã gồm 6 số, chỉ hiện trong ứng dụng Office 23 mà bạn vừa bấm đăng nhập. Không nhập mã do người khác gửi cho bạn.</small>
            <div className="auth-buttons">
              <button className="btn btn-primary" type="submit" disabled={normalizePairingCode(code).length !== 6}>Tiếp tục</button>
            </div>
          </form>
        ) : (
          <>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <div className="auth-buttons">
              <button className="btn auth-google google-signin" type="button" disabled={!auth || pending} onClick={() => void signIn()}>
                {pending ? <Loader2 className="auth-spin" size={20} aria-hidden="true" /> : <img src="/google.svg" width="20" height="20" alt="" />}
                {pending ? 'Đang chờ Google…' : 'Đăng nhập bằng Google'}
              </button>
            </div>
            <p className="auth-privacy"><Lock size={14} aria-hidden="true" />Tài khoản được mã hoá trước khi gửi về ứng dụng. Chỉ dùng tên, email và ảnh đại diện.</p>
          </>
        )}
      </section>
    </main>
  );
}
