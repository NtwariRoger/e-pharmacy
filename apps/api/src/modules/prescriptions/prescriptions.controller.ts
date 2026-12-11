import { Body, Controller, Get, HttpCode, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  attachPrescriptionSchema,
  objectIdSchema,
  Permission,
  PRESCRIPTION_MAX_FILE_BYTES,
  PRESCRIPTION_MAX_FILES,
  prescriptionListQuerySchema,
  prescriptionUploadSchema,
  rxDecisionSchema,
  RxDecisionInput,
  rxQueueQuerySchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { UploadedBinary } from '../storage/storage.service';
import { PrescriptionsService } from './prescriptions.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
/** Multer limits stop oversized uploads while streaming, before they fill memory. */
const uploadLimits = { limits: { fileSize: PRESCRIPTION_MAX_FILE_BYTES, files: PRESCRIPTION_MAX_FILES, fields: 20 } };

@ApiTags('Prescriptions')
@ApiBearerAuth()
@Controller()
export class PrescriptionsController {
  constructor(private readonly rx: PrescriptionsService) {}

  // ---------------------------------------------------------------- customer

  @Post('prescriptions')
  @RequirePermissions(Permission.PRESCRIPTIONS_UPLOAD)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(FilesInterceptor('files', PRESCRIPTION_MAX_FILES, uploadLimits))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: {
        files: { type: 'array', items: { type: 'string', format: 'binary' }, description: 'JPEG, PNG, WebP or PDF, max 8 MB each, up to 5' },
        orderId: { type: 'string' },
        patientName: { type: 'string' },
        patientDob: { type: 'string', format: 'date' },
        prescriberName: { type: 'string' },
        prescriberLicense: { type: 'string' },
        facility: { type: 'string' },
        issuedAt: { type: 'string', format: 'date' },
        customerNote: { type: 'string' },
      },
    },
  })
  @ApiOperation({ summary: 'Upload a prescription (stored encrypted in the private bucket). Optionally attach it to an order.' })
  upload(
    @CurrentUser() user: AuthUser,
    @UploadedFiles() files: UploadedBinary[],
    @Body(new ZodValidationPipe(prescriptionUploadSchema)) body: z.infer<typeof prescriptionUploadSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.rx.upload(user, files, body, meta);
  }

  @Get('prescriptions')
  @RequirePermissions(Permission.PRESCRIPTIONS_UPLOAD)
  @ApiZodQuery(prescriptionListQuerySchema)
  listMine(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(prescriptionListQuerySchema)) q: z.infer<typeof prescriptionListQuerySchema>) {
    return this.rx.listMine(user, q);
  }

  @Get('prescriptions/:id')
  @RequirePermissions(Permission.PRESCRIPTIONS_UPLOAD)
  getMine(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.rx.getMine(user, id);
  }

  @Post('orders/:id/prescription')
  @HttpCode(200)
  @RequirePermissions(Permission.PRESCRIPTIONS_UPLOAD)
  @ApiOperation({ summary: 'Attach an uploaded prescription to the parts of an order that need one' })
  @ApiZodBody(attachPrescriptionSchema)
  attach(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) orderId: string,
    @Body(new ZodValidationPipe(attachPrescriptionSchema)) body: z.infer<typeof attachPrescriptionSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.rx.attach(user, orderId, body.prescriptionId, meta);
  }

  // ---------------------------------------------------------------- pharmacist

  @Get('pharmacist/queue')
  @RequirePermissions(Permission.PRESCRIPTIONS_REVIEW)
  @ApiOperation({ summary: 'Prescriptions waiting for review in my store, oldest first' })
  @ApiZodQuery(rxQueueQuerySchema)
  queue(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(rxQueueQuerySchema)) q: z.infer<typeof rxQueueQuerySchema>) {
    return this.rx.queue(user, q);
  }

  @Post('pharmacist/queue/:subOrderId/claim')
  @HttpCode(200)
  @RequirePermissions(Permission.PRESCRIPTIONS_REVIEW)
  claim(@CurrentUser() user: AuthUser, @Param('subOrderId', idPipe) id: string) {
    return this.rx.claim(user, id);
  }

  @Get('pharmacist/queue/:subOrderId')
  @RequirePermissions(Permission.PRESCRIPTIONS_REVIEW)
  @ApiOperation({ summary: 'Prescription files (signed links), patient details, items and interaction warnings' })
  detail(@CurrentUser() user: AuthUser, @Param('subOrderId', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.rx.reviewDetail(user, id, meta);
  }

  @Post('pharmacist/decisions')
  @HttpCode(200)
  @RequirePermissions(Permission.PRESCRIPTIONS_REVIEW)
  @ApiOperation({ summary: 'Approve, reject (cancels + refunds that store’s part of the order) or request clarification' })
  @ApiZodBody(rxDecisionSchema)
  decide(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(rxDecisionSchema)) body: RxDecisionInput, @ReqMeta() meta: RequestMeta) {
    return this.rx.decide(user, body, meta);
  }

  // ---------------------------------------------------------------- compliance

  @Get('admin/prescriptions')
  @RequirePermissions(Permission.PRESCRIPTIONS_READ_ALL)
  @ApiZodQuery(prescriptionListQuerySchema)
  adminList(@Query(new ZodValidationPipe(prescriptionListQuerySchema)) q: z.infer<typeof prescriptionListQuerySchema>) {
    return this.rx.adminList(q);
  }

  @Get('admin/prescriptions/:id')
  @RequirePermissions(Permission.PRESCRIPTIONS_READ_ALL)
  @ApiOperation({ summary: 'Full prescription with review trail (every view is audited)' })
  adminGet(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.rx.adminGet(user, id, meta);
  }
}
