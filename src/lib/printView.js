// Printing / "Save as PDF".
//
// On iPhone/iPad, a web app launched from the Home Screen runs in "standalone"
// mode, and Apple disables window.print() there — so a Print button silently
// does nothing (it looks unclickable). This is an iOS limitation, not a bug in
// the button. Everywhere else (desktop browsers, a normal Safari tab, Android),
// window.print() works in place and gives the nicest result (selectable text,
// real pagination), so we keep using it.
//
// For the broken iOS-standalone case we render the current printable view into
// a fresh HTML document and open it in the real browser, which CAN print and
// save a PDF. The existing print styles come along via the same stylesheet
// links, and elements marked .no-print are dropped from the copy.
export function printView({ title = 'Budget', rootSelector = '.app-main' } = {}) {
  const iosStandalone = typeof navigator !== 'undefined' && navigator.standalone === true;
  if (!iosStandalone) {
    window.print();
    return;
  }
  try {
    const root = document.querySelector(rootSelector) || document.body;
    const clone = root.cloneNode(true);
    clone.querySelectorAll('.no-print').forEach((el) => el.remove());
    // Copy the page's stylesheets (as absolute URLs so they resolve from the
    // opened document) and inline <style> blocks, so the report looks right.
    const head = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
      .map((el) => (el.tagName === 'LINK' ? `<link rel="stylesheet" href="${el.href}">` : `<style>${el.textContent}</style>`))
      .join('\n');
    const docHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${head}
<style>body{background:#fff;margin:0;padding:16px}.app-main{max-width:none;margin:0}</style>
</head><body><main class="app-main">${clone.innerHTML}</main>
<script>window.addEventListener('load',function(){setTimeout(function(){try{window.focus();window.print();}catch(e){}},500);});</script>
</body></html>`;
    const url = URL.createObjectURL(new Blob([docHtml], { type: 'text/html' }));
    const w = window.open(url, '_blank');
    if (!w) {
      // Pop-up blocked: open through a user-gesture anchor instead.
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    // Anything unexpected: fall back to the in-place print (no-op on iOS
    // standalone, but correct everywhere else).
    window.print();
  }
}
