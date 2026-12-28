// Dates are stored as local calendar days ("YYYY-MM-DD"). Going through
// toISOString() or new Date("YYYY-MM-DD") uses UTC and can be off by a day.

export const formatLocalDate = (date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');

export const parseLocalDate = (value) => {
  const [year, month, day] = value.split('T')[0].split('-').map(Number);
  return new Date(year, month - 1, day);
};
