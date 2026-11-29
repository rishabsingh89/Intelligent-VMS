import type { FormEvent } from "react";
import "../login.css";
type LoginPageProps = {
  username: string; password: string; showPassword: boolean; signingIn: boolean; error: string;
  onUsernameChange: (value: string) => void; onPasswordChange: (value: string) => void;
  onTogglePassword: () => void; onSubmit: (event: FormEvent) => void;
};
export default function LoginPage(p: LoginPageProps) {
  return <main className="login-shell">
    <section className="login-identity">
      <div className="login-client"><div className="login-emblem-frame"><img src="/branding/mp-police.png" alt="Madhya Pradesh Police emblem" /></div><span><span lang="hi" className="department-hindi">मध्य प्रदेश पुलिस</span>MADHYA PRADESH POLICE<br /><small>CENTRALIZED SURVEILLANCE & MONITORING</small></span></div>
      <div className="login-introduction"><span className="login-eyebrow">MADHYA PRADESH POLICE</span><h1>Intelligent Video<br />Management System</h1><p className="login-tagline">Centralized Surveillance &amp; Monitoring</p><div className="login-rule" /><p>One workspace for live cameras, recording review and control-room operations.</p><div className="login-capabilities"><span>Live monitoring</span><span>Recording playback</span><span>Controlled access</span></div></div>
      <div className="login-identity-footer">MP POLICE <span>INTELLIGENT VMS</span></div>
    </section>
    <section className="login-auth-panel" aria-labelledby="sign-in-title"><div className="login-form-card">
      <span className="login-eyebrow">AUTHORIZED PERSONNEL ONLY</span><h2 id="sign-in-title">Sign in to your control room</h2><p className="login-subtitle">Use the credentials provided by your administrator.</p>
      <form className="login-form" onSubmit={p.onSubmit} aria-busy={p.signingIn}>
        <label htmlFor="username">Username</label><input id="username" aria-describedby={p.error ? "login-error" : undefined} autoComplete="username" autoCapitalize="none" spellCheck={false} value={p.username} onChange={e => p.onUsernameChange(e.target.value)} required maxLength={64} placeholder="Enter your username" />
        <label htmlFor="password">Password</label><div className="login-password"><input id="password" aria-describedby={p.error ? "login-error" : undefined} type={p.showPassword ? "text" : "password"} autoComplete="current-password" value={p.password} onChange={e => p.onPasswordChange(e.target.value)} required maxLength={256} placeholder="Enter your password" /><button type="button" onClick={p.onTogglePassword} aria-label={p.showPassword ? "Hide password" : "Show password"} aria-pressed={p.showPassword}>{p.showPassword ? "Hide" : "Show"}</button></div>
        {p.error && <div id="login-error" className="login-error-alert" role="alert">{p.error}</div>}
        <button className="login-submit" disabled={p.signingIn}>{p.signingIn ? "Signing in…" : "Secure Sign In"}<span aria-hidden="true"> →</span></button>
      </form><p className="login-help">Need access? Contact your system administrator.</p>
      <div className="login-provider"><span>DEVELOPED BY</span><strong>Eyroviz</strong><small>Technology provider · Intelligent VMS</small></div>
    </div><p className="login-access-notice">Restricted access · Authorized personnel only</p></section>
  </main>;
}
