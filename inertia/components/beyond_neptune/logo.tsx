// The gaps between the bands take the page colour. A mark on another colour
// needs its own --page.
export function Planet() {
  return (
    <svg viewBox="-42.9 -23.06 85.79 46.12" fill="none" aria-hidden="true">
      <g className="bn-tilt">
        <path
          fillRule="evenodd"
          d="M-46 0A46 13.8 0 1 0 46 0A46 13.8 0 1 0 -46 0ZM-40.4 0A40.4 12.12 0 1 0 40.4 0A40.4 12.12 0 1 0 -40.4 0Z"
          fill="#D93A2B"
        />
        <path
          fillRule="evenodd"
          d="M-41 0A41 12.3 0 1 0 41 0A41 12.3 0 1 0 -41 0ZM-35.4 0A35.4 10.62 0 1 0 35.4 0A35.4 10.62 0 1 0 -35.4 0Z"
          fill="#F29200"
        />
        <path
          fillRule="evenodd"
          d="M-36 0A36 10.8 0 1 0 36 0A36 10.8 0 1 0 -36 0ZM-31 0A31 9.3 0 1 0 31 0A31 9.3 0 1 0 -31 0Z"
          fill="#FFC94A"
        />
        <circle r="22" fill="var(--page)" />
        <circle r="20.5" fill="#0062D6" />
        <path
          d="M-22 5.05A31 9.3 0 0 0 22 5.05V13.62A46 13.8 0 0 1 -22 13.62Z"
          fill="var(--page)"
        />
        <path
          d="M-46 -.6V0A46 13.8 0 0 0 46 0V-.6H40.4V0A40.4 12.12 0 0 1 -40.4 0V-.6Z"
          fill="#D93A2B"
        />
        <path
          d="M-41 -.6V0A41 12.3 0 0 0 41 0V-.6H35.4V0A35.4 10.62 0 0 1 -35.4 0V-.6Z"
          fill="#F29200"
        />
        <path d="M-36 -.6V0A36 10.8 0 0 0 36 0V-.6H31V0A31 9.3 0 0 1 -31 0V-.6Z" fill="#FFC94A" />
      </g>
    </svg>
  )
}

export function Rings() {
  return (
    <svg viewBox="-52.99 -55.4 105.98 101.8" fill="none" aria-hidden="true">
      <circle cx="0" cy="-18" r="30" stroke="var(--page)" strokeWidth="16.4" />
      <circle cx="0" cy="-18" r="34.6" stroke="#D93A2B" strokeWidth="4.8" />
      <circle cx="0" cy="-18" r="30" stroke="#F29200" strokeWidth="4.8" />
      <circle cx="0" cy="-18" r="25.4" stroke="#FFC94A" strokeWidth="4.8" />
      <circle cx="-15.59" cy="9" r="30" stroke="var(--page)" strokeWidth="16.4" />
      <circle cx="-15.59" cy="9" r="34.6" stroke="#0062D6" strokeWidth="4.8" />
      <circle cx="-15.59" cy="9" r="30" stroke="#FFC94A" strokeWidth="4.8" />
      <circle cx="-15.59" cy="9" r="25.4" stroke="#D93A2B" strokeWidth="4.8" />
      <circle cx="15.59" cy="9" r="30" stroke="var(--page)" strokeWidth="16.4" />
      <circle cx="15.59" cy="9" r="34.6" stroke="#0B2A6B" strokeWidth="4.8" />
      <circle cx="15.59" cy="9" r="30" stroke="#0062D6" strokeWidth="4.8" />
      <circle cx="15.59" cy="9" r="25.4" stroke="#7CC0F5" strokeWidth="4.8" />
      <path d="M25.14 -34.37A30 30 0 0 1 27.11 -5.15" stroke="var(--page)" strokeWidth="16.4" />
      <path d="M28.61 -37.46A34.6 34.6 0 0 1 30.96 -2.55" stroke="#D93A2B" strokeWidth="4.8" />
      <path d="M24.81 -34.87A30 30 0 0 1 26.84 -4.61" stroke="#F29200" strokeWidth="4.8" />
      <path d="M21 -32.28A25.4 25.4 0 0 1 22.73 -6.66" stroke="#FFC94A" strokeWidth="4.8" />
      <path d="M-0.62 11.99A30 30 0 0 1 -26.75 -4.41" stroke="var(--page)" strokeWidth="16.4" />
      <path d="M-0.03 16.6A34.6 34.6 0 0 1 -31.16 -2.95" stroke="#D93A2B" strokeWidth="4.8" />
      <path d="M-0.02 12A30 30 0 0 1 -27.01 -4.95" stroke="#F29200" strokeWidth="4.8" />
      <path d="M-0.02 7.4A25.4 25.4 0 0 1 -22.87 -6.95" stroke="#FFC94A" strokeWidth="4.8" />
    </svg>
  )
}
