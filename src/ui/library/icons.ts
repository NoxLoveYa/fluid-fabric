// On the same grid of 24 and with the same stroke as the icons of the toolbar.

import { svg } from '../dom';

const ICONS = {
  // Four pictures, one of them chosen.
  looks: '<rect class="solid" x="3.5" y="4.500" width="7.500" height="6.500" rx="1.600"/><rect x="14" y="5" width="6.500" height="5.500" rx="1.200"/><rect x="4" y="14" width="6.500" height="5.500" rx="1.200"/><rect x="14" y="14" width="6.500" height="5.500" rx="1.200"/>',
  // A die that is still rolling.
  random: '<rect x="5" y="5" width="14" height="14" rx="3.200" transform="rotate(14 12 12)"/><g class="solid"><circle cx="9.600" cy="8.700" r="1.350"/><circle cx="12" cy="12" r="1.350"/><circle cx="14.400" cy="15.300" r="1.350"/></g>',
  share: '<path d="M10.200 13.800a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1.200 1.200"/><path d="M13.800 10.200a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1.200-1.200"/>',
  photo: '<path d="M4 8.300h3.700l1.500-2.500h5.600l1.500 2.500H20a.8.8 0 0 1 .8.8v9a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8v-9a.8.8 0 0 1 .8-.8Z"/><circle cx="12" cy="13.200" r="3.200"/>',
  video: '<rect x="3" y="6.500" width="12.500" height="11" rx="2"/><path d="m15.500 10.800 5.300-3v8.400l-5.300-3"/>',
  file: '<path d="M12 15.500V4M7.500 8.500 12 4l4.500 4.500M4.500 15v4.500h15V15"/>',
  picture: '<rect x="3.500" y="5" width="17" height="14" rx="2"/><circle class="solid" cx="8.700" cy="9.800" r="1.700"/><path d="m4 17 5-4 3.200 2.500 4-4.500 4.300 4.500"/>',
} as const;

export const libraryIcon = (name: keyof typeof ICONS) => svg('0 0 24 24', ICONS[name], 'icon');
