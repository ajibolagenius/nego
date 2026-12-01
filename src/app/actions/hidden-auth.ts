'use server'

import { redirect } from 'next/navigation'
import { validateAdmin } from '@/lib/admin/validation'

export async function authenticateHiddenPage(_formData: FormData) {
    const { isValid } = await validateAdmin()
    if (isValid) {
        redirect('/hidden/talents')
    }
    redirect('/login?redirect=' + encodeURIComponent('/hidden/talents'))
}
