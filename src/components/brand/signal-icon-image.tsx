export function SignalIconImage({ inset = 0 }: { inset?: number }) {
  return (
    <div
      style={{
        alignItems: "center",
        background: "#080b14",
        display: "flex",
        height: "100%",
        justifyContent: "center",
        padding: inset,
        width: "100%",
      }}
    >
      <svg viewBox="0 0 512 512" width="100%" height="100%" fill="none">
        <rect width="512" height="512" rx="112" fill="#121827" />
        <g fill="none" strokeLinecap="round" strokeWidth="54">
          <path d="M256 90a166 166 0 0 1 117.4 48.6" stroke="#4fe1b0" />
          <path d="M399.8 173a166 166 0 0 1 0 166" stroke="#30415e" />
          <path d="M373.4 373.4A166 166 0 0 1 256 422" stroke="#30415e" />
          <path d="M214.5 416.7A166 166 0 0 1 104.1 315" stroke="#30415e" />
          <path d="M95.7 214.5a166 166 0 0 1 77.3-102" stroke="#30415e" />
        </g>
        <circle cx="256" cy="256" r="38" fill="#4fe1b0" />
      </svg>
    </div>
  );
}
