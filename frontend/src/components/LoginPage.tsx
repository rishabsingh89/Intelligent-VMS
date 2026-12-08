import type { FormEvent } from "react";
import "../login.css";

type LoginPageProps = {
  username: string; password: string; showPassword: boolean; signingIn: boolean; error: string;
  onUsernameChange: (value: string) => void; onPasswordChange: (value: string) => void;
  onTogglePassword: () => void; onSubmit: (event: FormEvent) => void;
};

export default function LoginPage(p: LoginPageProps) {
  return <main className="login-shell police-login">
    <section className="login-identity" aria-label="Madhya Pradesh Police">
      <div className="login-client">
        <div className="login-emblem-frame">
          <img src="/branding/mp-police.png" alt="Madhya Pradesh Police emblem" />
        </div>
        <div>
          <strong lang="hi">मध्य प्रदेश पुलिस</strong>
          <span>MADHYA PRADESH POLICE</span>
        </div>
      </div>
      <div className="login-introduction">
        <h1>Camera Control Room</h1>
        <p>Live cameras, saved recordings and camera alerts.</p>
      </div>
    </section>
    <section className="login-auth-panel" aria-labelledby="sign-in-title">
      <div className="login-form-card">
        <h2 id="sign-in-title">Sign in</h2>
        <p className="login-subtitle">Use your staff username and password.</p>
        <form className="login-form" onSubmit={p.onSubmit} aria-busy={p.signingIn}>
          <label htmlFor="username">Username</label>
          <input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={p.username} onChange={e => p.onUsernameChange(e.target.value)}
            required maxLength={64} placeholder="Enter your username" />
          <label htmlFor="password">Password</label>
          <div className="login-password">
            <input id="password" type={p.showPassword ? "text" : "password"} autoComplete="current-password"
              value={p.password} onChange={e => p.onPasswordChange(e.target.value)}
              required maxLength={256} placeholder="Enter your password" />
            <button type="button" onClick={p.onTogglePassword}
              aria-label={p.showPassword ? "Hide password" : "Show password"} aria-pressed={p.showPassword}>
              {p.showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {p.error && <div className="login-error-alert" role="alert">{p.error}</div>}
          <button className="login-submit" disabled={p.signingIn}>
            {p.signingIn ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="login-help">Forgot your password? Contact your control room administrator.</p>
      </div>
      <p className="login-access-notice">For authorised staff only.</p>
    </section>
  </main>;
}
