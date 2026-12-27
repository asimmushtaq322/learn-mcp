function pageShell(title: string, bodyHtml: string): string {
	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — Stockroom MCP</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
    body { margin: 0; padding: 24px; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f172a; color: #f8fafc; }
    .card { width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 24px; box-sizing: border-box; box-shadow: 0 20px 40px rgba(0,0,0,0.35); }
    h1 { margin: 0 0 6px; font-size: 20px; }
    p.sub { margin: 0 0 18px; color: #94a3b8; font-size: 13px; line-height: 1.5; }
    label { display: block; font-size: 12px; color: #cbd5e1; margin: 10px 0 4px; font-weight: 600; }
    input, select { width: 100%; padding: 9px 11px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 14px; box-sizing: border-box; }
    .tabs { display: flex; gap: 8px; margin-bottom: 14px; }
    .tab { flex: 1; padding: 8px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #cbd5e1; font-weight: 600; cursor: pointer; }
    .tab.active { background: #2563eb; border-color: #3b82f6; color: #ffffff; }
    .btn { width: 100%; margin-top: 16px; padding: 10px 14px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    .btn.secondary { background: #334155; color: #f8fafc; margin-top: 8px; }
    .err { margin-top: 12px; padding: 9px 11px; border-radius: 8px; background: rgba(239,68,68,0.16); border: 1px solid #ef4444; color: #fecaca; font-size: 13px; display: none; }
    .box { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 12px; font-size: 13px; margin-bottom: 14px; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; word-break: break-all; color: #93c5fd; }
  </style>
</head>
<body>
  <div class="card">${bodyHtml}</div>
</body>
</html>`;
}

export function renderLoginPage(): string {
	return pageShell(
		"Sign In",
		`
    <h1>Stockroom Notes MCP</h1>
    <p class="sub">Sign in or create an account to connect your AI assistant (Claude or ChatGPT). A personal company workspace is created automatically on first sign-up.</p>
    <div class="tabs">
      <button type="button" id="tab-in" class="tab active" onclick="setMode('in')">Sign In</button>
      <button type="button" id="tab-up" class="tab" onclick="setMode('up')">Create Account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" style="display:none;">
        <label for="name">Full Name</label>
        <input id="name" type="text" placeholder="e.g. Ali Khan" autocomplete="name" />
      </div>
      <label for="email">Email Address</label>
      <input id="email" type="email" required placeholder="you@company.com" autocomplete="email" />
      <label for="password">Password (min 8 chars)</label>
      <input id="password" type="password" required minlength="8" autocomplete="current-password" />
      <button type="submit" id="submit-btn" class="btn">Sign In &amp; Continue</button>
      <div id="err" class="err"></div>
    </form>
    <script>
      let mode = 'in';
      function setMode(next) {
        mode = next;
        document.getElementById('name-wrap').style.display = next === 'up' ? 'block' : 'none';
        document.getElementById('tab-in').className = 'tab' + (next === 'in' ? ' active' : '');
        document.getElementById('tab-up').className = 'tab' + (next === 'up' ? ' active' : '');
        document.getElementById('submit-btn').textContent = next === 'up' ? 'Create Account & Continue' : 'Sign In & Continue';
      }
      document.getElementById('auth-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = document.getElementById('err');
        errEl.style.display = 'none';
        const email = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;
        const name = document.getElementById('name').value.trim();
        const endpoint = mode === 'up' ? '/api/auth/sign-up/email' : '/api/auth/sign-in/email';
        const payload = mode === 'up' ? { name: name || email.split('@')[0], email, password } : { email, password };
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(payload)
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            errEl.textContent = data.message || 'Authentication failed (' + res.status + ')';
            errEl.style.display = 'block';
            return;
          }
          if (window.location.search) {
            window.location.href = '/api/auth/oauth2/authorize' + window.location.search;
          } else {
            window.location.href = '/';
          }
        } catch (err) {
          errEl.textContent = err.message || 'Network error';
          errEl.style.display = 'block';
        }
      });
    </script>`,
	);
}

export function renderConsentPage(): string {
	return pageShell(
		"Authorize MCP Access",
		`
    <h1>Authorize Connection</h1>
    <p class="sub">An AI assistant is requesting permission to access your Stockroom account notes.</p>
    <div class="box">
      <div><strong>Client ID:</strong> <code id="client-id">-</code></div>
      <div style="margin-top:6px;"><strong>Scopes:</strong> <code id="scopes">-</code></div>
      <div style="margin-top:6px;"><strong>Signed-in User:</strong> <span id="user-label">Loading...</span></div>
      <div style="margin-top:6px;"><strong>Active Company:</strong> <span id="org-label">Personal Workspace</span></div>
    </div>
    <button type="button" class="btn" onclick="submitConsent(true)">Approve Access</button>
    <button type="button" class="btn secondary" onclick="submitConsent(false)">Deny</button>
    <div id="err" class="err"></div>
    <script>
      const params = new URLSearchParams(window.location.search);
      document.getElementById('client-id').textContent = params.get('client_id') || '(unknown)';
      document.getElementById('scopes').textContent = params.get('scope') || 'openid profile email';

      (async () => {
        try {
          const sessRes = await fetch('/api/auth/get-session', { credentials: 'include' });
          const sess = await sessRes.json().catch(() => null);
          if (sess && sess.user) {
            document.getElementById('user-label').textContent = sess.user.email || sess.user.name || sess.user.id;
          } else {
            document.getElementById('user-label').textContent = 'Not signed in';
          }
          const orgRes = await fetch('/api/auth/organization/list', { credentials: 'include' });
          const orgs = await orgRes.json().catch(() => []);
          if (Array.isArray(orgs) && orgs.length > 0) {
            const active = orgs.find(o => o.id === sess?.session?.activeOrganizationId) || orgs[0];
            document.getElementById('org-label').textContent = active.name + ' (' + active.id + ')';
            if (sess?.session?.activeOrganizationId !== active.id) {
              await fetch('/api/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ organizationId: active.id })
              });
            }
          }
        } catch {}
      })();

      async function submitConsent(accept) {
        const errEl = document.getElementById('err');
        errEl.style.display = 'none';
        try {
          const res = await fetch('/api/auth/oauth2/consent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              accept,
              oauth_query: window.location.search.slice(1)
            })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.url) {
            errEl.textContent = data.message || data.error_description || 'Consent request failed (' + res.status + ')';
            errEl.style.display = 'block';
            return;
          }
          window.location.href = data.url;
        } catch (err) {
          errEl.textContent = err.message || 'Network error';
          errEl.style.display = 'block';
        }
      }
    </script>`,
	);
}
