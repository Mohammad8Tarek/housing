import { describe, expect, it } from "vitest";
import {
  PROFILE_PHOTO_MAX_BYTES,
  formSnapshot,
  fullNameFields,
  profilePhotoError,
  propertyDisplayName,
} from "./profile-form-helpers";

describe("profilePhotoError", () => {
  it("accepts an image within the size limit", () => {
    expect(profilePhotoError({ type: "image/jpeg", size: 1000 }, true)).toBe(
      null,
    );
  });
  it("rejects a file that is not an image", () => {
    expect(
      profilePhotoError({ type: "application/pdf", size: 1000 }, false),
    ).toMatch(/image/);
  });
  it("rejects an image over the limit", () => {
    expect(
      profilePhotoError(
        { type: "image/png", size: PROFILE_PHOTO_MAX_BYTES + 1 },
        false,
      ),
    ).toMatch(/2MB/);
  });
});

describe("propertyDisplayName", () => {
  it("prefers the display name, then the name", () => {
    expect(
      propertyDisplayName({ name: "TAAL", displayName: "Taal Housing" }),
    ).toBe("Taal Housing");
    expect(propertyDisplayName({ name: " TAAL ", displayName: null })).toBe(
      "TAAL",
    );
    expect(propertyDisplayName(undefined)).toBe("");
  });
});

describe("formSnapshot", () => {
  const base = { firstName: "Ali", idDocuments: [] as any[] };
  it("is equal for the same values", () => {
    expect(formSnapshot({ ...base })).toBe(formSnapshot({ ...base }));
  });
  it("changes when a field, a document or the extra value changes", () => {
    const start = formSnapshot(base, null);
    expect(formSnapshot({ ...base, firstName: "Omar" }, null)).not.toBe(start);
    expect(
      formSnapshot(
        { ...base, idDocuments: [{ fileName: "id.pdf", fileData: "abc" }] },
        null,
      ),
    ).not.toBe(start);
    expect(formSnapshot(base, "data:image/png;base64,x")).not.toBe(start);
  });
});

describe("fullNameFields", () => {
  it("splits the typed name and fills in the other language", () => {
    const { fields, otherFull } = fullNameFields("Mohamed Tarek", "en", false);
    expect(fields).toMatchObject({ firstName: "Mohamed", lastName: "Tarek" });
    expect(fields.firstNameAr).toBe("محمد");
    expect(otherFull).toMatch(/^محمد /);
  });

  it("leaves the other language alone once it has its own text", () => {
    const { fields, otherFull } = fullNameFields("محمد طارق", "ar", true);
    expect(fields).toEqual({
      firstNameAr: "محمد",
      lastNameAr: "طارق",
      thirdNameAr: "",
      fourthNameAr: "",
    });
    expect(otherFull).toBeNull();
  });
});
