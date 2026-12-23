// Plain weft knit: one yarn per course, bent into loops that reach through the loops of the next course.

import { FINENESS } from '../../contracts/weave';
import { curve, ThreadField } from './threadField';

/** Stitches across and courses along one repeat, which makes a stitch half again as wide as a course is high. */
const WALES = 2;
const COURSES = 3;
/** How far a loop bulges sideways, in stitch widths. Far above 0.13 the loop gets a round head, like crochet. */
const BULGE = 0.13;
/** Half the height of a loop in courses. Above 0.5 the courses interlock, and at 1 the legs form a row of V shapes. */
const RISE = 1;

export function knit(): Uint8Array {
  const field = new ThreadField(FINENESS.knit);
  for (let course = 0; course < COURSES; course++) {
    field.thread(curve((s) => {
      const t = 2 * Math.PI * WALES * s;
      // The legs lie on top. Head and foot dip behind the legs of the loops above and below.
      const height = 0.5 - 0.3 * Math.cos(2 * t) + 0.2 * Math.cos(t);
      return [s - (BULGE / WALES) * Math.sin(2 * t), (course + 0.5 - RISE * Math.cos(t)) / COURSES, height];
    }, 192 * WALES));
  }
  return field.encode();
}
