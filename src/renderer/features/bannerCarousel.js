document.addEventListener("DOMContentLoaded", () => {
  const carousel = document.querySelector("#bannerCarousel");
  const slides = Array.from(carousel.querySelector(".banner-viewport").children);
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let selected = 0;
  let timer;
  let hovered = false;
  let lastWheelAt = -Infinity;
  let swipe;

  function schedule() {
    clearTimeout(timer);
    if (document.hidden || reducedMotion.matches || hovered || swipe) return;
    timer = setTimeout(() => select(selected + 1), 6000);
  }

  function select(index) {
    selected = (index + slides.length) % slides.length;
    slides.forEach((slide, position) => {
      const active = position === selected;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", String(!active));
      slide.inert = !active;
    });
    schedule();
  }

  carousel.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    const now = performance.now();
    const startsGesture = now - lastWheelAt >= 220;
    lastWheelAt = now;
    if (startsGesture) select(selected + Math.sign(event.deltaY));
  }, { passive: false });

  carousel.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    hovered = true;
    schedule();
  });

  carousel.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return;
    hovered = false;
    lastWheelAt = -Infinity;
    schedule();
  });

  carousel.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    schedule();
  });

  carousel.addEventListener("pointerup", (event) => {
    if (event.pointerId !== swipe?.id) return;
    const x = event.clientX - swipe.x;
    const y = event.clientY - swipe.y;
    swipe = null;
    if (Math.abs(x) >= 45 && Math.abs(x) > Math.abs(y)) {
      select(selected - Math.sign(x));
    } else {
      schedule();
    }
  });

  carousel.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== swipe?.id) return;
    swipe = null;
    schedule();
  });

  carousel.addEventListener("keydown", (event) => {
    if (event.target !== carousel || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    select(selected + (event.key === "ArrowRight" ? 1 : -1));
  });
  document.addEventListener("visibilitychange", schedule);
  reducedMotion.addEventListener("change", schedule);
  select(0);
});
