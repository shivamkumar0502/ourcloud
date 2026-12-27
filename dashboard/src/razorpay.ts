// Opens the Razorpay window. Card and UPI details go to Razorpay only: we never see them.
type Success = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
type Options = {
  key: string; amount: number; currency: string; name: string; description: string; order_id: string;
  prefill: { email: string }; theme: { color: string };
  handler: (response: Success) => void; modal: { ondismiss: () => void };
};
declare global {
  interface Window { Razorpay?: new (options: Options) => { open: () => void } }
}

let loading: Promise<void> | null = null;
function loadScript() {
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => { loading = null; script.remove(); reject(new Error('The payment window could not load. Check your internet or ad blocker')); };
    document.head.append(script);
  });
  return loading;
}

export type Order = { orderId: string; amount: number; currency: string; keyId: string; email: string; name: string };

// Resolves with the payment details, or null if the person closed the window
export async function payWithRazorpay(order: Order) {
  await loadScript();
  if (!window.Razorpay) throw new Error('The payment window could not load');
  const Checkout = window.Razorpay;
  return new Promise<{ orderId: string; paymentId: string; signature: string } | null>((resolve) => {
    new Checkout({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: 'ourcloud',
      description: `${order.name} plan`,
      order_id: order.orderId,
      prefill: { email: order.email },
      theme: { color: '#000000' },
      handler: (r) => resolve({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
      modal: { ondismiss: () => resolve(null) },
    }).open();
  });
}
