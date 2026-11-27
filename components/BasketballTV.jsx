export default function BasketballTV() {
  return (
    <a
      className="cafe-tv"
      href="https://methstreams.gs/line/"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Watch basketball on MethStreams (opens in a new tab)"
      title="Watch basketball on MethStreams — opens in a new tab"
      data-file="BasketballTV.jsx"
    >
      <span className="cafe-tv-mount" aria-hidden="true" />
      <span className="cafe-tv-cabinet" aria-hidden="true">
        <span className="cafe-tv-screen">
          <svg className="cafe-tv-court" viewBox="0 0 120 80" fill="none">
            <path fill="#b77539" d="M0 0h120v80H0z" />
            <path d="M0 16h120M0 32h120M0 48h120M0 64h120" stroke="#85532b" strokeWidth=".6" />
            <g stroke="#f5dfae" strokeWidth="1.4">
              <path d="M6 6h108v68H6zM60 6v68" />
              <circle cx="60" cy="40" r="13" />
              <path d="M6 25h20v30H6m108-30H94v30h20M6 13a29 29 0 0 1 0 54m108-54a29 29 0 0 0 0 54" />
            </g>
            <g className="cafe-tv-ball">
              <circle cx="88" cy="57" r="8" fill="#ed892e" stroke="#35251b" strokeWidth="1.4" />
              <path d="M80 57h16m-8-8v16m-6-13c6 1 6 9 12 10m-12 0c6-1 6-9 12-10" stroke="#35251b" strokeWidth="1" />
            </g>
          </svg>
          <span className="cafe-tv-play">▶</span>
          <span className="cafe-tv-caption">BASKETBALL</span>
        </span>
        <span className="cafe-tv-controls">
          <span className="cafe-tv-dial" />
          <span className="cafe-tv-speaker" />
        </span>
        <span className="cafe-tv-brand">DINELLI</span>
      </span>
    </a>
  );
}
