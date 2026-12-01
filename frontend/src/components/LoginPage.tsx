import type { FormEvent } from "react";
import "../login.css";
type LoginPageProps = {
  username: string; password: string; showPassword: boolean; signingIn: boolean; error: string;
  onUsernameChange: (value: string) => void; onPasswordChange: (value: string) => void;
  onTogglePassword: () => void; onSubmit: (event: FormEvent) => void;
};
export default function LoginPage(p: LoginPageProps) {
  return <main className="login-shell police-login">
    <section className="login-identity">
      <div className="login-client"><div className="login-emblem-frame"><img src="/branding/mp-police.png" alt="Madhya Pradesh Police emblem" /></div><span><strong lang="hi">&#2350;&#2343;&#2381;&#2351; &#2346;&#2381;&#2352;&#2342;&#2375;&#2358; &#2346;&#2369;&#2354;&#2367;&#2360;</strong><br />MADHYA PRADESH POLICE<br /><small>CCTV CONTROL ROOM</small></span></div>
      <div className="login-introduction"><span className="login-eyebrow">SURVEILLANCE &amp; MONITORING</span><h1>MP Police<br /><span>Camera Control Room</span></h1><p className="login-tagline">Simple CCTV Monitoring &amp; Recording</p><div className="login-rule" /><p>Watch live cameras, play saved videos, and check alerts from one easy screen.</p><div className="login-capabilities"><span>Live View</span><span>Saved Videos</span><span>Camera Alerts</span></div></div>
      <div className="login-identity-footer">MADHYA PRADESH POLICE <span>Powered by Eyroviz Technologies</span></div>
    </section>
    <section className="login-auth-panel" aria-labelledby="sign-in-title"><div className="login-form-card">
      <h2 id="sign-in-title">Login</h2>
      <form className="login-form" onSubmit={p.onSubmit} aria-busy={p.signingIn}>
        <label htmlFor="username">Username</label><input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={p.username} onChange={e => p.onUsernameChange(e.target.value)} required maxLength={64} placeholder="Enter username" />
        <label htmlFor="password">Password</label><div className="login-password"><input id="password" type={p.showPassword ? "text" : "password"} autoComplete="current-password" value={p.password} onChange={e => p.onPasswordChange(e.target.value)} required maxLength={256} placeholder="Enter password" /><button type="button" onClick={p.onTogglePassword} aria-label={p.showPassword ? "Hide password" : "Show password"} aria-pressed={p.showPassword}>{p.showPassword ? "Hide" : "Show"}</button></div>
        {p.error && <div className="login-error-alert" role="alert">{p.error}</div>}
        <button className="login-submit" disabled={p.signingIn}>{p.signingIn ? "Signing in…" : "Login"}<span aria-hidden="true"> →</span></button>
      </form><p className="login-help">Forgot password? Ask your control room admin.</p>
      <div className="login-provider"><img src="/branding/eyroviz.svg" alt="Eyroviz Technologies" /><span>TECHNOLOGY PARTNER</span><strong>Eyroviz Technologies</strong><small>Camera Monitoring &amp; Recording</small></div>
    </div><p className="login-access-notice">MP Police Control Room &middot; Staff Login</p></section>
  </main>;
}
