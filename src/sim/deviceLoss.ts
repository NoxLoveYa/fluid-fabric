// Tells whoever is interested that a device is lost. A `then` on `device.lost` cannot be taken back, and on a healthy device it
// never runs: a simulation that hooked it itself would stay in memory for as long as the device, with all that it holds.

type Listener = (message: string) => void;

const watching = new WeakMap<object, Set<Listener>>();

/**
 * The hook of one device. It is a function of its own, because closures of one scope share its variables: beside the listener
 * that `watchLoss` takes, the hook would keep the first one for ever.
 */
function hook(device: Pick<GPUDevice, 'lost'>): Set<Listener> {
  const listeners = new Set<Listener>();
  watching.set(device, listeners);
  void device.lost.then(({ reason, message }) => {
    if (reason !== 'destroyed') for (const each of listeners) each(message);
  });
  return listeners;
}

/** Calls `listener` when the device is lost, but not when it was destroyed on purpose. Returns how to stop watching. */
export function watchLoss(device: Pick<GPUDevice, 'lost'>, listener: Listener): () => void {
  const listeners = watching.get(device) ?? hook(device);
  listeners.add(listener);
  return () => listeners.delete(listener);
}
