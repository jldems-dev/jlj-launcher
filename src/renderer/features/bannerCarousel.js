document.addEventListener("DOMContentLoaded", () => {
  const carousel = document.querySelector("#bannerCarousel");
  const slides = Array.from(carousel.querySelector(".banner-viewport").children);
  let selected = 0;
  let timer;
  let touchInput = false;
  let lastWheelAt = -Infinity;
  let swipe;

  function restartAutoplay() {
    clearInterval(timer);
    if (document.hidden) return;

    timer = setInterval(() => {
      if (swipe || (!touchInput && carousel.matches(":hover"))) return;
      select(selected + 1);
    }, 6000);
  }

  function select(index) {
    selected = (index + slides.length) % slides.length;
    slides.forEach((slide, position) => {
      const active = position === selected;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", String(!active));
      slide.inert = !active;
    });
  }

  carousel.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    touchInput = false;
    const now = performance.now();
    const startsGesture = now - lastWheelAt >= 220;
    lastWheelAt = now;
    if (startsGesture) {
      select(selected + Math.sign(event.deltaY));
      restartAutoplay();
    }
  }, { passive: false });

  carousel.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "touch") touchInput = false;
  });

  carousel.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return;
    lastWheelAt = -Infinity;
    restartAutoplay();
  });

  carousel.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    touchInput = true;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });

  carousel.addEventListener("pointerup", (event) => {
    if (event.pointerId !== swipe?.id) return;
    const x = event.clientX - swipe.x;
    const y = event.clientY - swipe.y;
    swipe = null;
    if (Math.abs(x) >= 45 && Math.abs(x) > Math.abs(y)) {
      select(selected - Math.sign(x));
    }
    restartAutoplay();
  });

  for (const eventName of ["pointercancel", "lostpointercapture"]) {
    carousel.addEventListener(eventName, (event) => {
      if (event.pointerId !== swipe?.id) return;
      swipe = null;
      restartAutoplay();
    });
  }

  carousel.addEventListener("keydown", (event) => {
    if (event.target !== carousel || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    select(selected + (event.key === "ArrowRight" ? 1 : -1));
    restartAutoplay();
  });
  document.addEventListener("visibilitychange", () => {
    swipe = null;
    lastWheelAt = -Infinity;
    restartAutoplay();
  });
  select(0);
  restartAutoplay();
});
