/** Blue "(last good reading)" shown beside an odometer when Fleetx's current
 * reading is a device fault (e.g. AP39WN7302's 13,99,469 km), so the number
 * shown is the vehicle's last plausible reading instead. */
export function LastGoodOdometerTag({ date }: { date?: string | null }) {
  const day = date
    ? new Date(`${date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : null
  return (
    <span
      style={{ color: "#3b82f6", fontWeight: 500, marginLeft: 4, whiteSpace: "nowrap" }}
      title={`Fleetx's current odometer for this vehicle is a device fault; showing the last good reading${day ? ` (${day})` : ""}.`}
    >
      (last good reading)
    </span>
  )
}
