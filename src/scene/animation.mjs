import { LoopOnce } from 'three';

export function createPoseSampler(mixer, clips, timeOffset = 0) {
  const actions = clips.map((clip) => {
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    return action;
  });
  return (seconds) => {
    for (const action of actions) action.reset().play();
    mixer.setTime(Math.max(0, seconds + timeOffset));
  };
}
