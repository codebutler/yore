/*
 * hal_types.h — pc's instantiation of TamaLIB's hal_types.h.template
 * (the library requires the integrator to provide this file one level
 * above the tamalib/ source directory).
 *
 * Timestamps are microseconds (see tama_wasm.c's TS_FREQ): TamaLIB needs
 * ~30 µs granularity for cycle-accurate pacing, and the u32 wrap (~71 min)
 * is handled by the library's unsigned arithmetic.
 *
 * Copyright (C) 2021 Jean-Christophe Rona <jc@rona.fr> (template)
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the
 * Free Software Foundation; either version 2 of the License, or (at your
 * option) any later version. See LICENSE in this directory.
 */
#ifndef _HAL_TYPES_H_
#define _HAL_TYPES_H_

typedef unsigned char bool_t;
typedef unsigned char u4_t;
typedef unsigned char u5_t;
typedef unsigned char u8_t;
typedef unsigned short u12_t;
typedef unsigned short u13_t;
typedef unsigned int u32_t;
typedef unsigned int timestamp_t; /* unsigned so wrapping subtraction works */

#endif /* _HAL_TYPES_H_ */
