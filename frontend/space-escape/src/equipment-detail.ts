import { Group } from "three";
import { equipmentModel } from "./equipment-model";
import { finish, machinedRing, mergeMachinedParts } from "./machined-detail";

export function detailRifle(source: Group) {
  const model = new Group();
  model.add(equipmentModel(source, 1.12));
  const steel = finish(0x506777, 0.84, 0.36);
  const titanium = finish(0x6d7c82, 0.79, 0.31);
  const black = finish(0x151d23, 0.59, 0.42);
  const glass = finish(0x12353e, 0.42, 0.17, 0x11586b);

  const shroud = machinedRing([
    [0.041, 0], [0.048, 0.006], [0.049, 0.018], [0.046, 0.025], [0.044, 0.045],
    [0.044, 0.104], [0.049, 0.117], [0.049, 0.128], [0.044, 0.141], [0.034, 0.144],
    [0.025, 0.141], [0.022, 0.136], [0.024, 0.117], [0.029, 0.021], [0.038, 0], [0.041, 0],
  ], 48, 3).translate(0.08, 0.094, -0.481);
  const bore = machinedRing([
    [0.023, 0], [0.024, 0.015], [0.024, 0.034], [0.022, 0.048], [0.018, 0.049],
    [0.015, 0.044], [0.015, 0.012], [0.018, 0], [0.023, 0],
  ], 40, 3).translate(0.08, 0.094, -0.581);
  const lensShade = machinedRing([
    [0.028, 0], [0.032, 0.006], [0.033, 0.018], [0.033, 0.031], [0.030, 0.042],
    [0.026, 0.042], [0.023, 0.037], [0.023, 0.018], [0.025, 0], [0.028, 0],
  ], 40, 3).rotateY(Math.PI).translate(0.078, 0.193, 0.086);
  const sight = machinedRing([
    [0.001, 0], [0.012, -0.003], [0.021, -0.009], [0.024, -0.012],
    [0.024, -0.016], [0.021, -0.019], [0.001, -0.019],
  ], 36, 3).rotateY(Math.PI).translate(0.078, 0.193, 0.125);
  const fins = Array.from({ length: 6 }, (_, i) => machinedRing([
    [0.042, 0], [0.047, 0.001], [0.050, 0.003], [0.050, 0.005],
    [0.047, 0.007], [0.042, 0.008], [0.042, 0],
  ], 40, 2).translate(0.08, 0.094, -0.506 - i * 0.012));

  model.add(
    mergeMachinedParts("barrel_shroud", [shroud], steel),
    mergeMachinedParts("dark_bore", [bore, lensShade], black),
    mergeMachinedParts("heat_dissipation_rings", fins, titanium),
    mergeMachinedParts("rear_sight_lens", [sight], glass),
  );
  return model;
}
