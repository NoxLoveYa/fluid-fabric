// Plain weft knit: one yarn per course, bent into loops that reach through the loops of the next course.

import { FINENESS } from '../../contracts/weave';
import { curve, ThreadField } from './threadField';

/** Stitches across and courses along one repeat, which makes a stitch half again as wide as a course is high. */
const WALES = 2;
const COURSES = 3;
/** How far a loop bulges sideways, in stitch widths. Above 0.08 the yarn turns back and the loop gets a round head. */
const BULGE = 0.27;
/** Half the height of a loop in courses. Above 0.5 the courses interlock. */
const RISE = 0.66;

export function knit(): Uint8Array {
  const field = new ThreadField(FINENESS.knit);
  for (let course = 0; course < COURSES; course++) {
    field.thread(curve((s) => {
      const t = 2 * Math.PI * WALES * s;
      // The foot of a loop passes over the head of the loop below it.
      return [s - (BULGE / WALES) * Math.sin(2 * t), (course + 0.5 - RISE * Math.cos(t)) / COURSES, 0.55 + 0.45 * Math.cos(t)];
    }, 192 * WALES));
  }
  return field.encode();
}
