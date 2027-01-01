const systemTheme=window.matchMedia("(prefers-color-scheme: dark)");
const themeChoice=()=>["light","dark"].includes(location.hash.slice(1))?location.hash.slice(1):"system";
const activePalette=()=>themeChoice()==="system"?(systemTheme.matches?"dark":"light"):themeChoice();
document.documentElement.dataset.theme=activePalette();
document.querySelector('meta[name="theme-color"]').content=activePalette()==="dark"?"#101b28":"#f6f9fc";
