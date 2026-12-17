import moment from 'moment';

export const WEEKDAY_NAMES = Object.freeze([
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
]);

/**
 * Computes GitHub contribution grid metadata for a given calendar year.
 * Uses UTC dates to avoid local Daylight Saving Time shifts.
 *
 * @param {number} year
 * @returns {{
 *   year: number,
 *   isLeapYear: boolean,
 *   startDate: string,
 *   endDate: string,
 *   startWeekday: number,
 *   totalDays: number,
 *   totalWeeks: number
 * }}
 */
export function getYearMetadata(year) {
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    throw new RangeError(`Invalid year "${year}". Expected an integer between 1970 and 2100.`);
  }

  const startMoment = moment.utc(`${year}-01-01`, 'YYYY-MM-DD', true);
  const endMoment = moment.utc(`${year}-12-31`, 'YYYY-MM-DD', true);

  const isLeapYear = startMoment.isLeapYear();
  const totalDays = endMoment.diff(startMoment, 'days') + 1;
  const startWeekday = startMoment.day(); // 0 (Sunday) .. 6 (Saturday)
  const totalWeeks = Math.floor((startWeekday + totalDays - 1) / 7) + 1;

  return {
    year,
    isLeapYear,
    startDate: startMoment.format('YYYY-MM-DD'),
    endDate: endMoment.format('YYYY-MM-DD'),
    startWeekday,
    totalDays,
    totalWeeks,
  };
}

/**
 * Builds the ordered list of calendar cells for a year with GitHub X/Y grid coordinates.
 * - X-axis (`x`): week column index starting at 0 (spans 53-54 columns across a full year).
 * - Y-axis (`y`): weekday row index (0 = Sunday through 6 = Saturday).
 *
 * @param {number} year
 * @returns {{
 *   metadata: ReturnType<typeof getYearMetadata>,
 *   cells: Array<{
 *     date: string,
 *     x: number,
 *     y: number,
 *     dayIndex: number,
 *     month: number,
 *     monthName: string,
 *     dayOfMonth: number
 *   }>
 * }}
 */
export function buildCalendarGrid(year) {
  const metadata = getYearMetadata(year);
  const startMoment = moment.utc(metadata.startDate, 'YYYY-MM-DD', true);
  const cells = [];

  for (let dayIndex = 0; dayIndex < metadata.totalDays; dayIndex += 1) {
    const current = startMoment.clone().add(dayIndex, 'days');
    const offsetFromOrigin = metadata.startWeekday + dayIndex;
    const x = Math.floor(offsetFromOrigin / 7);
    const y = current.day();

    cells.push({
      date: current.format('YYYY-MM-DD'),
      x,
      y,
      dayIndex,
      month: current.month(),
      monthName: current.format('MMM'),
      dayOfMonth: current.date(),
    });
  }

  return { metadata, cells };
}

/**
 * Computes non-overlapping X-axis column positions for month labels (Jan..Dec).
 *
 * @param {Array<{ x: number, month: number, monthName: string, dayOfMonth: number }>} cells
 * @returns {Array<{ month: number, label: string, x: number }>}
 */
export function getMonthLabels(cells) {
  const monthStarts = [];
  let lastLabeledX = -10;

  for (const cell of cells) {
    if (cell.dayOfMonth !== 1) continue;

    // Require at least 2 week columns between consecutive labels so Jan/Feb never collide
    // when Jan 1 begins near the end of week 0.
    if (cell.x - lastLabeledX >= 2) {
      monthStarts.push({
        month: cell.month,
        label: cell.monthName,
        x: cell.x,
      });
      lastLabeledX = cell.x;
    }
  }

  return monthStarts;
}

/**
 * Maps an ordered array of simulated daily activity entries onto calendar cells.
 *
 * @param {number} year
 * @param {Array<{ count: number, level: number, type: string }>} activities
 * @returns {{
 *   metadata: ReturnType<typeof getYearMetadata>,
 *   monthLabels: Array<{ month: number, label: string, x: number }>,
 *   contributions: Array<{
 *     date: string,
 *     count: number,
 *     level: number,
 *     type: string,
 *     x: number,
 *     y: number
 *   }>
 * }}
 */
export function mapActivitiesToCalendar(year, activities) {
  const { metadata, cells } = buildCalendarGrid(year);

  if (!Array.isArray(activities) || activities.length !== cells.length) {
    throw new Error(
      `Activity array length (${activities?.length ?? 0}) does not match days in ${year} (${cells.length}).`,
    );
  }

  const contributions = cells.map((cell, index) => {
    const entry = activities[index];
    return {
      date: cell.date,
      count: entry.count,
      level: entry.level,
      type: entry.type,
      x: cell.x,
      y: cell.y,
    };
  });

  return {
    metadata,
    monthLabels: getMonthLabels(cells),
    contributions,
  };
}
