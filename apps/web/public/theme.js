{
  let choice
  try { choice = localStorage.getItem('ospa.theme') } catch {}
  try {
    document.documentElement.dataset.theme = choice === 'light' || choice === 'dark'
      ? choice : matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light'
  } catch {
    document.documentElement.dataset.theme = 'light'
  }
}
