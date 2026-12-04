try {
  var st = JSON.parse(localStorage.getItem('pmt.state') || '{}');
  if (st && st.theme === 'light') document.documentElement.classList.add('light');
} catch (_) {}
