(() => {
  const frame = document.getElementById("buzz-frame");
  window.dameBolaBuzz.onTrigger((color) => {
    document.documentElement.style.setProperty("--buzz-color", color || "#ff1e1e");
    frame.classList.remove("active");
    void frame.offsetWidth;
    frame.classList.add("active");
  });
})();
