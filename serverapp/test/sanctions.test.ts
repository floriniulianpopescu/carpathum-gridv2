import { expect, test } from "bun:test";
import { imoCheckDigitValid, parseEuDate, parseEuVessels } from "../src/ingest/sanctions";

test("EU date of application: normal, stray punctuation, ddmmyyyy (as found in the official file)", () => {
  expect(parseEuDate("25.6.2024")).toEqual({ date: "2024-06-25", note: null });
  expect(parseEuDate("21.5.2025\u2019").date).toBe("2025-05-21");
  expect(parseEuDate("24102025")).toEqual({
    date: "2025-10-24",
    note: 'read as ddmmyyyy from "24102025"',
  });
  expect(parseEuDate("soon").date).toBeNull();
});

test("EU vessel rows: entry number → XLII-n, separator rows skipped", () => {
  const v = parseEuVessels([
    ["", "Vessel name at designation time", "IMO number", "Date of application", "Link"],
    ["1", "Angara", "9179842", "25.6.2024", "https://eur-lex.europa.eu/x"],
    ["", "", "", "", ""],
  ]);
  expect(v).toHaveLength(1);
  expect(v[0]).toMatchObject({
    list_id: "eu_vessels",
    entry_ref: "XLII-1",
    name: "Angara",
    imo: "9179842",
    listed_on: "2024-06-25",
  });
});

test("IMO check digit", () => {
  expect(imoCheckDigitValid("9179842")).toBe(true);
  expect(imoCheckDigitValid("9179843")).toBe(false);
});
