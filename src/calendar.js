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
 * Returns today's date string in UTC (`YYYY-MM-DD`).
 * Using UTC avoids local-midnight vs UTC date inversions when generating commit dates.
 *
 * @param {moment.Moment} [nowMoment]
 * @returns {string}
 */
export function getTodayUtcDate(nowMoment = moment.utc()) {
  return nowMoment.clone().utc().format('YYYY-MM-DD');
}

/**
 * Computes GitHub's rolling 52-week profile range ending today (Sunday-start).
 * Matches GitHub's default "contributions in the last year" grid (365-371 days).
 *
 * @param {number} [rollingWeeks=52]
 * @param {moment.Moment} [referenceNow]
 * @returns {{ startDate: string, endDate: string }}
 */
export function getDefaultRollingRange(rollingWeeks = 52, referenceNow = moment.utc()) {
  const endMoment = referenceNow.clone().utc().startOf('day');
  const endWeekday = endMoment.day(); // 0 (Sun) .. 6 (Sat)
  const currentWeekSunday = endMoment.clone().subtract(endWeekday, 'days');
  const startMoment = currentWeekSunday.clone().subtract(rollingWeeks, 'weeks');

  return {
    startDate: startMoment.format('YYYY-MM-DD'),
    endDate: endMoment.format('YYYY-MM-DD'),
  };
}

/**
 * Resolves the target inclusive [startDate, endDate] range from CLI/config options.
 *
 * @param {object} [options]
 * @param {moment.Moment} [nowMoment]
 * @returns {{ startDate: string, endDate: string, mode: string, year: number|null }}
 */
export function resolveDateRange(options = {}, nowMoment = moment.utc()) {
  const todayStr = getTodayUtcDate(nowMoment);
  const allowFuture = Boolean(options.allowFuture);

  if (options.year !== undefined && options.year !== null) {
    const year = Number(options.year);
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      throw new RangeError(`Invalid year "${options.year}". Expected an integer between 1970 and 2100.`);
    }

    const startDate = `${year}-01-01`;
    let endDate = `${year}-12-31`;

    if (!allowFuture) {
      if (startDate > todayStr) {
        throw new RangeError(
          `Year ${year} starts in the future (today is ${todayStr}). Pass --allow-future to override.`,
        );
      }
      if (endDate > todayStr) {
        endDate = todayStr;
      }
    }

    return { startDate, endDate, mode: 'year', year };
  }

  if (options.startDate || options.endDate) {
    const endDate = options.endDate || todayStr;
    const endM = moment.utc(endDate, 'YYYY-MM-DD', true);
    if (!endM.isValid()) {
      throw new RangeError(`Invalid endDate "${endDate}". Expected YYYY-MM-DD.`);
    }

    const clampedEnd = !allowFuture && endDate > todayStr ? todayStr : endDate;
    const clampedEndM = moment.utc(clampedEnd, 'YYYY-MM-DD', true);

    let startDate = options.startDate;
    if (!startDate) {
      const spanDays = Number.isInteger(options.days) ? options.days : 365;
      startDate = clampedEndM.clone().subtract(spanDays - 1, 'days').format('YYYY-MM-DD');
    }

    const startM = moment.utc(startDate, 'YYYY-MM-DD', true);
    if (!startM.isValid()) {
      throw new RangeError(`Invalid startDate "${startDate}". Expected YYYY-MM-DD.`);
    }
    if (startDate > clampedEnd) {
      throw new RangeError(`startDate (${startDate}) cannot be after endDate (${clampedEnd}).`);
    }

    return { startDate, endDate: clampedEnd, mode: 'custom', year: null };
  }

  if (options.days !== undefined && options.days !== null) {
    const days = Number(options.days);
    if (!Number.isInteger(days) || days < 1 || days > 3660) {
      throw new RangeError(`Invalid days "${options.days}". Expected an integer between 1 and 3660.`);
    }
    const endDate = todayStr;
    const startDate = moment.utc(endDate, 'YYYY-MM-DD', true)
      .subtract(days - 1, 'days')
      .format('YYYY-MM-DD');

    return { startDate, endDate, mode: 'days', year: null };
  }

  const rollingWeeks = Number.isInteger(options.rollingWeeks) ? options.rollingWeeks : 52;
  const rolling = getDefaultRollingRange(rollingWeeks, nowMoment);
  return { ...rolling, mode: 'rolling', year: null };
}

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
  const totalDays = endMoment.diff(startMoment, 'days') + 1;
  const startWeekday = startMoment.day();
  const totalWeeks = Math.floor((startWeekday + totalDays - 1) / 7) + 1;

  return {
    year,
    isLeapYear: startMoment.isLeapYear(),
    startDate: startMoment.format('YYYY-MM-DD'),
    endDate: endMoment.format('YYYY-MM-DD'),
    startWeekday,
    totalDays,
    totalWeeks,
  };
}

/**
 * Builds calendar grid cells with GitHub X/Y coordinates for any [startDate, endDate] range.
 *
 * @param {string} startDate - YYYY-MM-DD
 * @param {string} endDate - YYYY-MM-DD
 */
export function buildRangeGrid(startDate, endDate) {
  const startMoment = moment.utc(startDate, 'YYYY-MM-DD', true);
  const endMoment = moment.utc(endDate, 'YYYY-MM-DD', true);

  if (!startMoment.isValid() || !endMoment.isValid()) {
    throw new RangeError(`Invalid range [${startDate}, ${endDate}]. Expected YYYY-MM-DD.`);
  }
  if (endMoment.isBefore(startMoment)) {
    throw new RangeError(`endDate (${endDate}) must be >= startDate (${startDate}).`);
  }

  const totalDays = endMoment.diff(startMoment, 'days') + 1;
  const startWeekday = startMoment.day();
  const totalWeeks = Math.floor((startWeekday + totalDays - 1) / 7) + 1;
  const cells = [];

  for (let dayIndex = 0; dayIndex < totalDays; dayIndex += 1) {
    const current = startMoment.clone().add(dayIndex, 'days');
    const offsetFromOrigin = startWeekday + dayIndex;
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

  const metadata = {
    year: startMoment.year() === endMoment.year() ? startMoment.year() : null,
    isLeapYear: startMoment.year() === endMoment.year() ? startMoment.isLeapYear() : false,
    startDate,
    endDate,
    startWeekday,
    totalDays,
    totalWeeks,
  };

  return { metadata, cells, monthLabels: getMonthLabels(cells) };
}

/**
 * Builds the ordered list of calendar cells for a full calendar year with GitHub X/Y coordinates.
 *
 * @param {number} year
 */
export function buildCalendarGrid(year) {
  const meta = getYearMetadata(year);
  const { cells } = buildRangeGrid(meta.startDate, meta.endDate);
  return { metadata: meta, cells };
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
    if (cell.dayOfMonth !== 1 && cell.dayIndex !== 0) continue;

    // Require at least 2 week columns between consecutive labels so adjacent months never collide.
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
 * Maps an ordered array of daily activity entries onto calendar range cells.
 *
 * @param {string} startDate
 * @param {string} endDate
 * @param {Array<{ count: number, level: number, type: string }>} activities
 */
export function mapActivitiesToRange(startDate, endDate, activities) {
  const { metadata, cells, monthLabels } = buildRangeGrid(startDate, endDate);

  if (!Array.isArray(activities) || activities.length !== cells.length) {
    throw new Error(
      `Activity array length (${activities?.length ?? 0}) does not match days in ${startDate}..${endDate} (${cells.length}).`,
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

  return { metadata, monthLabels, contributions };
}

/**
 * Maps an ordered array of daily activity entries onto a full calendar year's cells.
 *
 * @param {number} year
 * @param {Array<{ count: number, level: number, type: string }>} activities
 */
export function mapActivitiesToCalendar(year, activities) {
  const meta = getYearMetadata(year);
  if (!Array.isArray(activities) || activities.length !== meta.totalDays) {
    throw new Error(
      `Activity array length (${activities?.length ?? 0}) does not match days in ${year} (${meta.totalDays}).`,
    );
  }
  return mapActivitiesToRange(meta.startDate, meta.endDate, activities);
}
