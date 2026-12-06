const ramp = (now: number, from: number, to: number) => Math.min(1, Math.max(0, (now - from) / (to - from)));
const ease = (t: number) => t * t * (3 - 2 * t);

// Clock shared by the car mesh and pit crew. A jam delays tyre work, not the initial jack lift.
export function pitService(now: number, duration: number, fault: number) {
  const clean = Math.max(2, duration - fault);
  const release = clean * 0.31 + fault;
  const fitTyre = clean * 0.57 + fault;
  const detachWing = clean * 0.34 + fault;
  const fitWing = clean * 0.79 + fault;
  const lower = duration - 0.31;
  return {
    lift: ease(ramp(now, 0.15, 0.47)) * (1 - ease(ramp(now, lower, duration - 0.05))),
    gun: Math.max(ramp(now, 0.36, 0.48) * (1 - ramp(now, release - 0.08, release)),
      ramp(now, fitTyre, fitTyre + 0.05) * (1 - ramp(now, fitTyre + 0.10, fitTyre + 0.21))),
    wheelsOff: now >= release && now < fitTyre,
    tyreOn: ease(ramp(now, release + 0.08, fitTyre)),
    wingOff: now >= detachWing,
    wingInstalled: now >= fitWing,
    wingFitting: ease(ramp(now, detachWing + 0.18, fitWing)),
    wingDrag: ease(ramp(now, detachWing, fitWing - 0.12)),
  };
}
