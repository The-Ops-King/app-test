/** Served at /pair. The one-time code stays in the URL fragment, so it never reaches server logs. */
export const PAIR_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair Toolbox</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0c0b0a; color: #f5f3ee;
         font: 16px/1.5 system-ui, sans-serif; padding: 24px; box-sizing: border-box; }
  main { max-width: 420px; width: 100%; }
  .eyebrow { font: 500 12px ui-monospace, monospace; letter-spacing: .14em; color: #a4a098; }
  h1 { font-weight: 500; letter-spacing: -.02em; margin: 8px 0 16px; }
  a.button { display: block; text-align: center; background: #3f7d5c; color: #f5f3ee; text-decoration: none;
             padding: 16px; border-radius: 6px; font-weight: 500; }
  p { color: #a4a098; }
</style>
</head>
<body>
<main>
  <div class="eyebrow">TOOLBOX · ALARMS</div>
  <h1>Pair this phone</h1>
  <a class="button" id="go" href="#">Open Toolbox to pair</a>
  <p id="msg">Tap the button on your Android phone with Toolbox installed. The link works once and expires after 30 minutes.</p>
</main>
<script>
  const code = location.hash.slice(1);
  const go = document.getElementById('go');
  if (!code) {
    go.remove();
    document.getElementById('msg').textContent = 'This link is missing its pairing code. Ask for a new link.';
  } else {
    const api = location.origin;
    go.href = 'intent://pair?code=' + encodeURIComponent(code) + '&api=' + encodeURIComponent(api) +
      '#Intent;scheme=toolbox;package=com.theopsking.toolbox;end';
  }
</script>
</body>
</html>`;
