(() => {
  const square = document.getElementById("red-square");

  square.addEventListener("click", () => {
    window.dameBolaAlert.openApp();
  });

  window.dameBolaAlert.onStartFlash(() => {
    // Restart animation cleanly from bright state on each buzz
    square.classList.remove("flashing");
    void square.offsetWidth;
    square.classList.add("flashing");
  });
})();
